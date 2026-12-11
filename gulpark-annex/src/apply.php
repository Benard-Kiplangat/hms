<?php
/* GET /apply/rooms */
function h_rooms(): void
{
    rate_limit('rooms:' . client_ip(), 90, 60);
    $sid = sid();
    [$open, $msg] = booking_state();
    if (!$open) json_out(['rooms' => [], 'bookingNotice' => $msg]);

    $rows = q_all(
        "SELECT id, name FROM rooms
         WHERE offered_online = 1
           AND (status = 'vacant' OR (status = 'held' AND (held_until < ? OR held_by = ?)))
         ORDER BY id",
        [time(), $sid]
    );
    // ids are strings: the page compares them with <option>.value using ===
    $rooms = array_map(fn($r) => ['id' => (string)$r['id'], 'name' => $r['name']], $rows);
    json_out(['rooms' => $rooms, 'bookingNotice' => '']);
}

/* POST /apply/reserve  {roomId, occupants} */
function h_reserve(): void
{
    rate_limit('reserve:' . client_ip(), 12, 300);
    $sid = sid();
    [$open, $msg] = booking_state();
    if (!$open) fail($msg, 403);

    $in = json_body();
    $roomId = (int)($in['roomId'] ?? 0);
    $occ = (int)($in['occupants'] ?? 0);
    if ($roomId < 1) fail('Choose a room first.');
    if (!in_array($occ, [1, 2], true)) fail('Choose 1 or 2 occupants.');

    $now = time();
    $until = $now + cfg('hold_minutes') * 60;
    $pdo = db();
    $pdo->exec('BEGIN IMMEDIATE');
    try {
        // A visitor holds only one room at a time.
        q_run("UPDATE rooms SET status = 'vacant', held_by = NULL, held_until = NULL, held_occupants = NULL
               WHERE status = 'held' AND held_by = ? AND id <> ?", [$sid, $roomId]);

        $n = q_run(
            "UPDATE rooms SET status = 'held', held_by = ?, held_until = ?, held_occupants = ?
             WHERE id = ? AND offered_online = 1
               AND (status = 'vacant' OR (status = 'held' AND (held_until < ? OR held_by = ?)))",
            [$sid, $until, $occ, $roomId, $now, $sid]
        );
        if ($n !== 1) {
            $pdo->exec('ROLLBACK');
            fail('That room was just taken. Tap Refresh rooms and pick another.', 409);
        }
        $pdo->exec('COMMIT');
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->exec('ROLLBACK');
        throw $e;
    }

    $room = q_one('SELECT * FROM rooms WHERE id = ?', [$roomId]);
    $a = quote_amounts((int)$room['rent_single'], $occ);
    json_out([
        'roomId'      => (string)$room['id'],
        'roomName'    => $room['name'],
        'occupants'   => $occ,
        'total'       => $a['total'],
        'deposit'     => $a['deposit'],
        'balance'     => $a['balance'],
        'totalText'   => ksh($a['total']),
        'depositText' => ksh($a['deposit']),
        'balanceText' => ksh($a['balance']),
        'expires'     => date('c', $until),
    ]);
}

/* ---------- validation helpers ---------- */
function in_text(array $p, string $key, int $max, string $label, bool $required = true): string
{
    $v = $p[$key] ?? '';
    $v = is_string($v) ? trim($v) : '';
    if ($v === '') {
        if ($required) fail("Please fill in: $label.");
        return '';
    }
    if (mb_strlen($v) > $max) fail("$label is too long.");
    return $v;
}

function normalise_county(string $c): string
{
    return preg_replace("/\s+'/", "'", $c);   // page option reads "Murang 'a"
}

function check_upload(?array $f, string $label, bool $required): ?array
{
    if (!$f || ($f['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_NO_FILE) {
        if ($required) fail("Please upload: $label.");
        return null;
    }
    if ($f['error'] !== UPLOAD_ERR_OK) {
        $tooBig = in_array($f['error'], [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true);
        fail($tooBig ? "$label must be 5 MB or smaller." : "$label could not be uploaded. Please try again.", $tooBig ? 413 : 400);
    }
    if ($f['size'] > cfg('max_upload_bytes')) fail("$label must be 5 MB or smaller.", 413);
    if (!is_uploaded_file($f['tmp_name'])) fail("$label could not be uploaded.");

    $ext = strtolower(pathinfo($f['name'], PATHINFO_EXTENSION));
    $mime = (new finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']);
    $allowed = [
        'pdf'  => ['application/pdf'],
        'jpg'  => ['image/jpeg'],
        'jpeg' => ['image/jpeg'],
        'png'  => ['image/png'],
        'heic' => ['image/heic', 'image/heif', 'application/octet-stream'],
        'heif' => ['image/heic', 'image/heif', 'application/octet-stream'],
    ];
    $ok = isset($allowed[$ext]) && in_array($mime, $allowed[$ext], true);
    if ($ok && in_array($ext, ['heic', 'heif'], true)) {
        $head = (string)file_get_contents($f['tmp_name'], false, null, 0, 12);
        $ok = substr($head, 4, 4) === 'ftyp';
    }
    if (!$ok) fail("$label must be a PDF, JPG, PNG or HEIC file.");

    return ['tmp' => $f['tmp_name'], 'ext' => $ext, 'mime' => $mime, 'size' => (int)$f['size'],
            'name' => mb_substr(basename($f['name']), 0, 120)];
}

/* POST /apply  (multipart form) */
function h_apply(): void
{
    rate_limit('apply:' . client_ip(), 10, 600);
    if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 0 && empty($_POST) && empty($_FILES)) {
        fail('The attachments are too large. Choose smaller files.', 413);
    }
    $sid = sid();
    $p = $_POST;

    $type = in_text($p, 'applicantType', 20, 'Applicant type');
    if (!in_array($type, ['Student', 'Working / Other'], true)) fail('Choose Student or Working / Other.');

    $name   = in_text($p, 'name', 100, 'Full name');
    $gender = in_text($p, 'gender', 10, 'Gender');
    if (!in_array($gender, ['Male', 'Female'], true)) fail('Choose a gender.');
    $idNo   = in_text($p, 'idNumber', 32, 'ID number');
    $phone  = in_text($p, 'phone', 30, 'Phone / WhatsApp number');
    if (!preg_match('/^\+?[0-9 ()-]{9,20}$/', $phone)) fail('Enter a valid phone number.');
    $email  = in_text($p, 'email', 120, 'Email address');
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) fail('Enter a valid email address.');

    $county = normalise_county(in_text($p, 'county', 90, 'Home county'));
    if (!in_array($county, cfg('counties'), true)) fail('Choose a valid home county.');
    $subCounty = in_text($p, 'subCounty', 90, 'Home sub-county');
    $ward      = in_text($p, 'ward', 90, 'Home ward');
    $village   = in_text($p, 'village', 100, 'Village');

    $contactName  = in_text($p, 'contactName', 100, 'Parent / guardian name');
    $relationship = in_text($p, 'relationship', 50, 'Relationship to applicant');
    $contactPhone = in_text($p, 'contactPhone', 30, 'Parent / guardian phone');
    if (!preg_match('/^\+?[0-9 ()-]{9,20}$/', $contactPhone)) fail('Enter a valid parent / guardian phone number.');

    $extra = [];
    if ($type === 'Student') {
        $extra['institution']   = in_text($p, 'institution', 100, 'University or college');
        $extra['studentNumber'] = in_text($p, 'studentNumber', 60, 'Student admission / registration number');
        $extra['programme']     = in_text($p, 'programme', 100, 'Programme / course');
        $year = (int)in_text($p, 'year', 2, 'Year of study');
        if ($year < 1 || $year > 12) fail('Year of study must be between 1 and 12.');
        $extra['year']     = $year;
        $extra['semester'] = in_text($p, 'semester', 30, 'Semester');
        $docSpec = ['admissionLetter' => 'University admission letter', 'studentId' => 'Student ID card'];
    } else {
        $extra['occupation']   = in_text($p, 'occupation', 100, 'Job / occupation');
        $extra['employer']     = in_text($p, 'employer', 120, 'Employer / organisation');
        $extra['workLocation'] = in_text($p, 'workLocation', 120, 'Workplace location');
        $extra['workDetails']  = in_text($p, 'workDetails', 250, 'Workplace address or landmark');
        $docSpec = ['nationalId' => 'National ID card'];
    }

    $startYear  = in_text($p, 'startYear', 4, 'Rental start year');
    $startMonth = in_text($p, 'startMonth', 2, 'Rental start month');
    if (!preg_match('/^20\d\d$/', $startYear) || !preg_match('/^(0[1-9]|1[0-2])$/', $startMonth)) fail('Choose a valid rental start month.');
    $start = $startYear . '-' . $startMonth;
    if (strcmp($start, cfg('min_start')) < 0) fail('Choose December 2026 or a later rental start.');
    $notes = in_text($p, 'notes', 400, 'Additional information', false);

    foreach (['confirmed' => 'the details confirmation', 'principalAccepted' => 'the principal tenant statement', 'termsAccepted' => 'the tenant terms',
              'paymentAcknowledged' => 'the payment confirmation'] as $k => $label) {
        if (($p[$k] ?? '') !== 'yes') fail("Please tick $label.");
    }
    if (($p['termsVersion'] ?? '') !== cfg('terms_version')) fail('The terms have changed. Refresh the page and try again.', 409);

    $choice = $p['paymentChoice'] ?? '';
    if (!in_array($choice, ['deposit', 'full'], true)) fail('Choose to pay 75% now or in full.');
    $code = strtoupper(trim((string)($p['paymentCode'] ?? '')));
    if (!preg_match('/^[A-Z0-9]{8,20}$/', $code)) fail('Enter the M-Pesa transaction code from your confirmation message.');

    $roomId = (int)($p['roomId'] ?? 0);
    if ($roomId < 1) fail('Reserve a room first.');

    $uploads = [];
    foreach ($docSpec as $field => $label) {
        $u = check_upload($_FILES[$field] ?? null, $label, (bool)cfg('require_documents'));
        if ($u) $uploads[$field] = $u;
    }

    $pdo = db();
    $saved = [];
    $pdo->exec('BEGIN IMMEDIATE');
    try {
        // Safe retry: the page re-sends after a timeout, so return the existing application.
        $existing = q_one("SELECT * FROM applications WHERE session_id = ? AND room_id = ? AND status IN ('pending','approved')", [$sid, $roomId]);
        if ($existing) {
            $pdo->exec('COMMIT');
            json_out(apply_response($existing));
        }

        $room = q_one('SELECT * FROM rooms WHERE id = ?', [$roomId]);
        if (!$room) fail('That room does not exist.', 404);
        $occ = (int)($room['held_occupants'] ?? 0);

        if ($room['status'] === 'held' && $room['held_by'] === $sid) {
            // still mine (even if the timer ran out, nobody else has taken it)
        } elseif ($room['status'] === 'vacant' && (int)$room['offered_online'] === 1) {
            $occ = (int)($p['occupants'] ?? 0);   // hold was released; re-acquire it
        } else {
            $pdo->exec('ROLLBACK');
            fail('Your room hold has expired and the room is no longer available. Choose another room.', 409);
        }
        if (!in_array($occ, [1, 2], true)) {
            $pdo->exec('ROLLBACK');
            fail('Reserve the room again to confirm the number of occupants.', 409);
        }

        $q = quote_amounts((int)$room['rent_single'], $occ);
        $expected = $choice === 'full' ? $q['total'] : $q['deposit'];

        if (q_one('SELECT 1 FROM payments WHERE mpesa_code = ?', [$code])) {
            $pdo->exec('ROLLBACK');
            fail('That M-Pesa code has already been submitted. Check the code and try again.', 409);
        }

        $now = time();
        $ref = make_reference();
        q_run(
            'INSERT INTO applications(reference, session_id, room_id, applicant_type, occupants, start_month, total_amount, payment_choice,
                name, phone, phone_key, id_number, email, data, notes, terms_version, terms_accepted_at, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            [$ref, $sid, $roomId, $type, $occ, $start, $q['total'], $choice,
             $name, $phone, phone_key($phone), $idNo, $email,
             json_encode(['gender' => $gender, 'county' => $county, 'subCounty' => $subCounty, 'ward' => $ward, 'village' => $village,
                          'guardian' => ['name' => $contactName, 'relationship' => $relationship, 'phone' => $contactPhone]] + $extra,
                         JSON_UNESCAPED_UNICODE),
             $notes, cfg('terms_version'), $now, $now, $now]
        );
        $appId = (int)$pdo->lastInsertId();

        q_run('INSERT INTO payments(application_id, kind, mpesa_code, amount_expected, submitted_at) VALUES (?,?,?,?,?)',
            [$appId, $choice, $code, $expected, $now]);

        $dir = cfg('upload_dir');
        if (!is_dir($dir)) @mkdir($dir, 0750, true);
        foreach ($uploads as $field => $u) {
            $stored = bin2hex(random_bytes(16)) . '.' . $u['ext'];
            if (!move_uploaded_file($u['tmp'], $dir . '/' . $stored)) throw new RuntimeException('Could not store upload');
            @chmod($dir . '/' . $stored, 0640);
            $saved[] = $dir . '/' . $stored;
            q_run('INSERT INTO documents(application_id, kind, original_name, stored_name, mime, size, sha256, created_at) VALUES (?,?,?,?,?,?,?,?)',
                [$appId, $field, $u['name'], $stored, $u['mime'], $u['size'], hash_file('sha256', $dir . '/' . $stored), $now]);
        }

        q_run("UPDATE rooms SET status = 'booked', held_until = NULL, held_occupants = NULL WHERE id = ?", [$roomId]);
        issue_receipt($appId, 'ack');
        $pdo->exec('COMMIT');
    } catch (PDOException $e) {
        if ($pdo->inTransaction()) $pdo->exec('ROLLBACK');
        foreach ($saved as $f) @unlink($f);
        if (str_contains($e->getMessage(), 'mpesa_code')) fail('That M-Pesa code has already been submitted.', 409);
        error_log('apply failed: ' . $e->getMessage());
        fail('The application could not be saved. Please try again.', 500);
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->exec('ROLLBACK');
        foreach ($saved as $f) @unlink($f);
        error_log('apply failed: ' . $e->getMessage());
        fail('The application could not be saved. Please try again.', 500);
    }

    $app = q_one('SELECT * FROM applications WHERE id = ?', [$appId]);
    notify($email, "Gulpark Annex Rentals: application $ref received",
        "Hello $name,\n\nWe received your rental application ($ref) for {$room['name']}.\nPayment code: $code. The Owner will verify your payment and update your status.\n"
        . "Check status any time: /apply/status\n");
    if (cfg('owner_email')) notify(cfg('owner_email'), "New rental application $ref", "$name · {$room['name']} · code $code · " . ksh($expected) . "\n");

    json_out(apply_response($app), 201);
}

function find_app_by_ref_phone(string $ref, string $phone): ?array
{
    $ref = strtoupper(trim($ref));
    $app = q_one('SELECT * FROM applications WHERE reference = ?', [$ref]);
    if (!$app || phone_key($phone) === '' || !hash_equals($app['phone_key'], phone_key($phone))) return null;
    return $app;
}

/* POST /apply/status  {reference, phone} */
function h_status(): void
{
    rate_limit('status:' . client_ip(), 15, 600);
    $in = json_body();
    $app = find_app_by_ref_phone((string)($in['reference'] ?? ''), (string)($in['phone'] ?? ''));
    if (!$app) fail('No application found for that reference and phone number.', 404);

    $room = q_one('SELECT name FROM rooms WHERE id = ?', [$app['room_id']]);
    $paid = verified_sum((int)$app['id']);
    $payments = array_map(fn($r) => [
        'kind' => $r['kind'], 'code' => $r['mpesa_code'], 'status' => $r['status'], 'reason' => $r['reject_reason'],
    ], q_all('SELECT kind, mpesa_code, status, reject_reason FROM payments WHERE application_id = ? ORDER BY id', [$app['id']]));

    json_out(apply_response($app) + [
        'room'        => $room['name'],
        'total'       => $app['total_amount'],
        'totalText'   => ksh((int)$app['total_amount']),
        'paidText'    => ksh($paid),
        'balanceText' => ksh(max(0, (int)$app['total_amount'] - $paid)),
        'canPay'      => in_array($app['status'], ['pending', 'approved'], true) && $app['payment_status'] !== 'paid',
        'payments'    => $payments,
    ]);
}

/* POST /apply/balance  {reference, phone, code}: submit the 25% balance (or a replacement code) */
function h_balance(): void
{
    rate_limit('balance:' . client_ip(), 8, 600);
    $in = json_body();
    $app = find_app_by_ref_phone((string)($in['reference'] ?? ''), (string)($in['phone'] ?? ''));
    if (!$app) fail('No application found for that reference and phone number.', 404);
    if (!in_array($app['status'], ['pending', 'approved'], true)) fail('This application is no longer open for payments.', 409);

    $code = strtoupper(trim((string)($in['code'] ?? '')));
    if (!preg_match('/^[A-Z0-9]{8,20}$/', $code)) fail('Enter the M-Pesa transaction code from your confirmation message.');

    $appId = (int)$app['id'];
    $remaining = (int)$app['total_amount'] - verified_sum($appId) - pending_expected_sum($appId);
    if ($remaining <= 0) fail('You already have a payment waiting for verification that covers the full amount.', 409);

    try {
        q_run("INSERT INTO payments(application_id, kind, mpesa_code, amount_expected, submitted_at) VALUES (?, 'balance', ?, ?, ?)",
            [$appId, $code, $remaining, time()]);
    } catch (PDOException $e) {
        fail('That M-Pesa code has already been submitted.', 409);
    }
    q_run('UPDATE applications SET updated_at = ? WHERE id = ?', [time(), $appId]);
    if (cfg('owner_email')) notify(cfg('owner_email'), "Balance code for {$app['reference']}", "{$app['name']} submitted $code for " . ksh($remaining) . "\n");
    json_out(['ok' => true, 'message' => 'Code received. The Owner will verify it before move-in.', 'amountText' => ksh($remaining)], 201);
}
