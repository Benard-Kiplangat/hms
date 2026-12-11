<?php
function cfg(?string $key = null)
{
    static $c = null;
    if ($c === null) $c = require __DIR__ . '/config.php';
    return $key === null ? $c : ($c[$key] ?? null);
}

function esc($s): string
{
    return htmlspecialchars((string)$s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function json_out(array $data, int $code = 200): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function fail(string $message, int $code = 400): void
{
    json_out(['error' => $message], $code);
}

function json_body(): array
{
    $raw = file_get_contents('php://input');
    $d = json_decode($raw ?: '', true);
    return is_array($d) ? $d : [];
}

function client_ip(): string
{
    return $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';
}

function is_https(): bool
{
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
}

/* Anonymous browser session = random id in an HttpOnly cookie. Holds are tied to it. */
function sid(): string
{
    $c = $_COOKIE['gp_sid'] ?? '';
    if (is_string($c) && preg_match('/^[a-f0-9]{32}$/', $c)) return $c;
    $c = bin2hex(random_bytes(16));
    setcookie('gp_sid', $c, [
        'expires'  => time() + 7 * 86400,
        'path'     => '/',
        'secure'   => is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    $_COOKIE['gp_sid'] = $c;
    return $c;
}

function rate_limit(string $key, int $max, int $seconds): void
{
    $now = time();
    $row = q_one('SELECT window_start, hits FROM rate_limits WHERE k = ?', [$key]);
    if (!$row || $now - (int)$row['window_start'] >= $seconds) {
        q_run('INSERT OR REPLACE INTO rate_limits(k, window_start, hits) VALUES (?, ?, 1)', [$key, $now]);
        return;
    }
    if ((int)$row['hits'] >= $max) {
        header('Retry-After: ' . max(1, $seconds - ($now - (int)$row['window_start'])));
        fail('Too many attempts. Please wait a moment and try again.', 429);
    }
    q_run('UPDATE rate_limits SET hits = hits + 1 WHERE k = ?', [$key]);
}

/* Booking window (Kenya time). Returns [isOpen, message]. */
function booking_state(): array
{
    $tz = new DateTimeZone(cfg('timezone'));
    $open  = new DateTime(cfg('booking_open'), $tz);
    $close = new DateTime(cfg('booking_close'), $tz);
    $now = time();
    if ($now < $open->getTimestamp())  return [false, 'Phase 1 bookings open on ' . $open->format('j F Y') . '.'];
    if ($now > $close->getTimestamp()) return [false, 'Phase 1 bookings closed on ' . $close->format('j F Y') . '.'];
    return [true, ''];
}

function ksh(int $n): string
{
    return 'KSh ' . number_format($n);
}

function quote_amounts(int $rentSingle, int $occupants): array
{
    $total = $rentSingle * $occupants;
    $deposit = (int)round($total * cfg('deposit_percent') / 100);
    return ['total' => $total, 'deposit' => $deposit, 'balance' => $total - $deposit];
}

function phone_key(string $phone): string
{
    $d = preg_replace('/\D+/', '', $phone);
    return substr($d, -9);
}

function make_reference(): string
{
    $alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    do {
        $r = 'GP-';
        for ($i = 0; $i < 6; $i++) $r .= $alpha[random_int(0, strlen($alpha) - 1)];
    } while (q_one('SELECT 1 FROM applications WHERE reference = ?', [$r]));
    return $r;
}

/* Signed, unguessable receipt links (no login needed for the applicant). */
function receipt_token(string $ref, string $kind): string
{
    return substr(hash_hmac('sha256', $ref . '|' . $kind, cfg('secret')), 0, 24);
}

function receipt_url(string $ref, string $kind): string
{
    return '/receipt/' . $ref . '/' . $kind . '?t=' . receipt_token($ref, $kind);
}

function audit(string $actor, string $action, string $entity, int $entityId, string $detail = ''): void
{
    q_run('INSERT INTO audit_log(actor, action, entity, entity_id, detail, at) VALUES (?,?,?,?,?,?)',
        [$actor, $action, $entity, $entityId, $detail, time()]);
}

function notify(string $to, string $subject, string $body): void
{
    if ($to === '') return;
    q_run('INSERT INTO outbox(to_addr, subject, body, created_at) VALUES (?,?,?,?)', [$to, $subject, $body, time()]);
    $id = (int)db()->lastInsertId();
    if (cfg('mail_enabled')) {
        $headers = 'From: Gulpark Annex Rentals <' . cfg('mail_from') . ">\r\nContent-Type: text/plain; charset=UTF-8";
        if (@mail($to, $subject, $body, $headers)) q_run('UPDATE outbox SET sent_at = ? WHERE id = ?', [time(), $id]);
    }
}

function verified_sum(int $appId): int
{
    return (int)(q_one("SELECT COALESCE(SUM(amount_received),0) AS s FROM payments WHERE application_id = ? AND status = 'verified'", [$appId])['s'] ?? 0);
}

function pending_expected_sum(int $appId): int
{
    return (int)(q_one("SELECT COALESCE(SUM(amount_expected),0) AS s FROM payments WHERE application_id = ? AND status = 'submitted'", [$appId])['s'] ?? 0);
}

function recalc_payment_status(int $appId): void
{
    $app = q_one('SELECT total_amount FROM applications WHERE id = ?', [$appId]);
    $sum = verified_sum($appId);
    $ps = $sum >= (int)$app['total_amount'] ? 'paid' : ($sum > 0 ? 'partial' : 'unpaid');
    q_run('UPDATE applications SET payment_status = ?, updated_at = ? WHERE id = ?', [$ps, time(), $appId]);
}

function status_label(array $a): string
{
    switch ($a['status']) {
        case 'rejected':  return 'Application not approved';
        case 'cancelled': return 'Booking cancelled';
        case 'moved_in':  return 'Moved in';
        case 'approved':
            return $a['payment_status'] === 'paid'
                ? 'Approved and fully paid. Collect your key with the final receipt'
                : 'Approved. Balance due before move-in';
    }
    return $a['payment_status'] === 'unpaid' ? 'Awaiting payment verification' : 'Payment verified. Awaiting approval';
}

function apply_response(array $app): array
{
    $out = [
        'reference'      => $app['reference'],
        'status'         => status_label($app),
        'acknowledgment' => receipt_url($app['reference'], 'ack'),
    ];
    if (q_one("SELECT 1 FROM receipts WHERE application_id = ? AND kind = 'final'", [$app['id']])) {
        $out['finalReceipt'] = receipt_url($app['reference'], 'final');
    }
    return $out;
}

function issue_receipt(int $appId, string $kind): array
{
    $existing = q_one('SELECT * FROM receipts WHERE application_id = ? AND kind = ?', [$appId, $kind]);
    if ($existing) return $existing;
    q_run('INSERT INTO receipts(application_id, kind, issued_at) VALUES (?,?,?)', [$appId, $kind, time()]);
    $id = (int)db()->lastInsertId();
    $number = ($kind === 'final' ? 'GP-RCT-' : 'GP-ACK-') . str_pad((string)$id, 6, '0', STR_PAD_LEFT);
    q_run('UPDATE receipts SET number = ? WHERE id = ?', [$number, $id]);
    return q_one('SELECT * FROM receipts WHERE id = ?', [$id]);
}

function release_room(int $roomId): void
{
    q_run("UPDATE rooms SET status = 'vacant', held_by = NULL, held_until = NULL, held_occupants = NULL WHERE id = ?", [$roomId]);
}
