<?php
function admin_auth(): string
{
    $h = $_SERVER['HTTP_AUTHORIZATION'] ?? ($_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? ($_SERVER['HTTP_X_ADMIN_TOKEN'] ?? ''));
    $token = preg_replace('/^Bearer\s+/i', '', trim($h));
    $real = (string)cfg('admin_token');
    // Brute-force guard before the comparison.
    rate_limit('admin:' . client_ip(), 400, 300);
    if ($real === '' || str_starts_with($real, 'CHANGE-ME') || !hash_equals($real, $token)) {
        fail('Unauthorized', 401);
    }
    return 'owner';
}

/* Routes under /admin/api/... ; $m = method, $rest = path after /admin/api */
function h_admin(string $m, string $rest): void
{
    $actor = admin_auth();
    $in = $m === 'POST' ? json_body() : [];

    if ($m === 'GET' && $rest === '/applications') {
        $where = '1=1';
        $args = [];
        if (!empty($_GET['status'])) { $where .= ' AND a.status = ?'; $args[] = $_GET['status']; }
        if (!empty($_GET['payment'])) { $where .= ' AND a.payment_status = ?'; $args[] = $_GET['payment']; }
        if (!empty($_GET['q'])) {
            $like = '%' . $_GET['q'] . '%';
            $where .= ' AND (a.name LIKE ? OR a.reference LIKE ? OR a.phone LIKE ? OR a.id_number LIKE ? OR r.name LIKE ?)';
            array_push($args, $like, $like, $like, $like, $like);
        }
        $rows = q_all("SELECT a.id, a.reference, a.name, a.phone, a.status, a.payment_status, a.occupants, a.total_amount,
                              a.start_month, a.created_at, r.name AS room
                       FROM applications a JOIN rooms r ON r.id = a.room_id
                       WHERE $where ORDER BY a.id DESC LIMIT 300", $args);
        foreach ($rows as &$row) $row['paid'] = verified_sum((int)$row['id']);
        json_out(['applications' => $rows]);
    }

    if ($m === 'GET' && preg_match('#^/applications/(\d+)$#', $rest, $x)) {
        $app = q_one('SELECT a.*, r.name AS room FROM applications a JOIN rooms r ON r.id = a.room_id WHERE a.id = ?', [$x[1]]);
        if (!$app) fail('Not found', 404);
        $app['data'] = json_decode($app['data'], true);
        unset($app['session_id']);
        json_out([
            'application' => $app,
            'paid'        => verified_sum((int)$app['id']),
            'payments'    => q_all('SELECT * FROM payments WHERE application_id = ? ORDER BY id', [$app['id']]),
            'documents'   => q_all('SELECT id, kind, original_name, mime, size FROM documents WHERE application_id = ?', [$app['id']]),
            'receipts'    => q_all('SELECT number, kind, issued_at FROM receipts WHERE application_id = ?', [$app['id']]),
        ]);
    }

    if ($m === 'GET' && preg_match('#^/documents/(\d+)$#', $rest, $x)) {
        $d = q_one('SELECT * FROM documents WHERE id = ?', [$x[1]]);
        $path = $d ? cfg('upload_dir') . '/' . $d['stored_name'] : '';
        if (!$d || !is_file($path)) fail('Not found', 404);
        header('Content-Type: ' . ($d['mime'] === 'application/octet-stream' ? 'image/heic' : $d['mime']));
        header('Content-Disposition: inline; filename="' . preg_replace('/[^A-Za-z0-9._-]/', '_', $d['original_name']) . '"');
        header('X-Content-Type-Options: nosniff');
        readfile($path);
        exit;
    }

    if ($m === 'POST' && preg_match('#^/payments/(\d+)/(verify|reject)$#', $rest, $x)) {
        $pay = q_one('SELECT * FROM payments WHERE id = ?', [$x[1]]);
        if (!$pay) fail('Not found', 404);
        if ($pay['status'] !== 'submitted') fail('This payment was already processed.', 409);
        $appId = (int)$pay['application_id'];
        if ($x[2] === 'verify') {
            $amt = (int)($in['amount'] ?? 0);
            if ($amt < 1) fail('Enter the amount actually received (KSh).');
            q_run("UPDATE payments SET status = 'verified', amount_received = ?, verified_at = ?, verified_by = ? WHERE id = ?", [$amt, time(), $actor, $pay['id']]);
            recalc_payment_status($appId);
            audit($actor, 'payment.verify', 'payment', (int)$pay['id'], "amount=$amt code={$pay['mpesa_code']}");
        } else {
            $reason = mb_substr(trim((string)($in['reason'] ?? '')), 0, 200) ?: 'Could not be verified';
            q_run("UPDATE payments SET status = 'rejected', reject_reason = ?, verified_at = ?, verified_by = ? WHERE id = ?", [$reason, time(), $actor, $pay['id']]);
            audit($actor, 'payment.reject', 'payment', (int)$pay['id'], $reason);
        }
        $app = q_one('SELECT * FROM applications WHERE id = ?', [$appId]);
        notify($app['email'], "Gulpark Annex Rentals: update on {$app['reference']}", 'Status: ' . status_label($app) . "\nCheck details at /apply/status\n");
        json_out(['ok' => true, 'status' => status_label($app)]);
    }

    if ($m === 'POST' && preg_match('#^/applications/(\d+)/(approve|reject|cancel|final-receipt|move-in)$#', $rest, $x)) {
        $app = q_one('SELECT * FROM applications WHERE id = ?', [$x[1]]);
        if (!$app) fail('Not found', 404);
        $appId = (int)$app['id'];
        $act = $x[2];

        if ($app['status'] === 'moved_in' && $act !== 'final-receipt') fail('The tenant has already moved in.', 409);

        if ($act === 'approve') {
            if ($app['status'] !== 'pending') fail('Only pending applications can be approved.', 409);
            if (verified_sum($appId) < 1) fail('Verify the first payment before approving.', 409);
            q_run("UPDATE applications SET status = 'approved', updated_at = ? WHERE id = ?", [time(), $appId]);
        } elseif ($act === 'reject' || $act === 'cancel') {
            if (!in_array($app['status'], ['pending', 'approved'], true)) fail('This application is already closed.', 409);
            q_run('UPDATE applications SET status = ?, updated_at = ? WHERE id = ?', [$act === 'reject' ? 'rejected' : 'cancelled', time(), $appId]);
            release_room((int)$app['room_id']);
        } elseif ($act === 'final-receipt') {
            if (!in_array($app['status'], ['approved', 'moved_in'], true) || $app['payment_status'] !== 'paid') {
                fail('The final receipt needs an approved application with 100% of the rent verified.', 409);
            }
            issue_receipt($appId, 'final');
        } else { // move-in
            if ($app['status'] !== 'approved' || $app['payment_status'] !== 'paid') fail('Move-in needs an approved, fully paid application.', 409);
            if (!q_one("SELECT 1 FROM receipts WHERE application_id = ? AND kind = 'final'", [$appId])) fail('Issue the final receipt first.', 409);
            q_run("UPDATE applications SET status = 'moved_in', updated_at = ? WHERE id = ?", [time(), $appId]);
            q_run("UPDATE rooms SET status = 'occupied' WHERE id = ?", [$app['room_id']]);
        }
        audit($actor, "application.$act", 'application', $appId);
        $app = q_one('SELECT * FROM applications WHERE id = ?', [$appId]);
        notify($app['email'], "Gulpark Annex Rentals: update on {$app['reference']}", 'Status: ' . status_label($app) . "\nCheck details at /apply/status\n");
        json_out(['ok' => true, 'status' => status_label($app)]);
    }

    if ($m === 'GET' && $rest === '/rooms') {
        json_out(['rooms' => q_all('SELECT id, name, rent_single, status, offered_online FROM rooms ORDER BY id')]);
    }

    if ($m === 'POST' && preg_match('#^/rooms/(\d+)$#', $rest, $x)) {
        $room = q_one('SELECT * FROM rooms WHERE id = ?', [$x[1]]);
        if (!$room) fail('Not found', 404);
        $name = isset($in['name']) ? trim((string)$in['name']) : $room['name'];
        $rent = isset($in['rent_single']) ? (int)$in['rent_single'] : (int)$room['rent_single'];
        $online = isset($in['offered_online']) ? ((int)(bool)$in['offered_online']) : (int)$room['offered_online'];
        if ($name === '' || mb_strlen($name) > 60 || $rent < 1) fail('Invalid room details.');
        try {
            q_run('UPDATE rooms SET name = ?, rent_single = ?, offered_online = ? WHERE id = ?', [$name, $rent, $online, $room['id']]);
        } catch (PDOException $e) {
            fail('Another room already has that name.', 409);
        }
        audit($actor, 'room.update', 'room', (int)$room['id'], json_encode($in));
        json_out(['ok' => true]);
    }

    fail('Not found', 404);
}
