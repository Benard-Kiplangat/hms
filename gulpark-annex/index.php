<?php
declare(strict_types=1);

require __DIR__ . '/src/lib.php';
require __DIR__ . '/src/db.php';
require __DIR__ . '/src/apply.php';
require __DIR__ . '/src/admin.php';
require __DIR__ . '/src/pages.php';

date_default_timezone_set(cfg('timezone'));
ini_set('display_errors', '0');
set_exception_handler(function (Throwable $e) {
    error_log($e);
    if (!headers_sent()) json_out(['error' => 'Server error. Please try again.'], 500);
});

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$base = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '')), '/');
if ($base !== '' && str_starts_with($path, $base)) $path = substr($path, strlen($base));
$path = '/' . trim($path, '/');

// --- Applicant routes (these match what the page already calls) ---
if ($method === 'GET'  && $path === '/apply/rooms')   h_rooms();
if ($method === 'POST' && $path === '/apply/reserve') h_reserve();
if ($method === 'POST' && $path === '/apply')         h_apply();
if ($method === 'POST' && $path === '/apply/status')  h_status();
if ($method === 'POST' && $path === '/apply/balance') h_balance();
if ($method === 'GET'  && $path === '/apply/status')  { render_status_page(); exit; }

// Serve the rental form itself if you saved it as apply.html next to this file.
if ($method === 'GET' && $path === '/apply' && is_file(__DIR__ . '/apply.html')) {
    sid();   // make sure the session cookie exists before the page loads
    header('Content-Type: text/html; charset=utf-8');
    readfile(__DIR__ . '/apply.html');
    exit;
}

// --- Receipts (signed link, no login) ---
if ($method === 'GET' && preg_match('#^/receipt/(GP-[A-Z0-9]{6})/(ack|final)$#', $path, $m)) {
    rate_limit('receipt:' . client_ip(), 40, 300);
    $t = (string)($_GET['t'] ?? '');
    if (!hash_equals(receipt_token($m[1], $m[2]), $t)) { http_response_code(404); echo 'Not found'; exit; }
    $app = q_one('SELECT * FROM applications WHERE reference = ?', [$m[1]]);
    if (!$app) { http_response_code(404); echo 'Not found'; exit; }
    render_receipt($app, $m[2]);
    exit;
}

// --- Owner area ---
if ($method === 'GET' && $path === '/admin' && is_file(__DIR__ . '/admin.html')) {
    header('Content-Type: text/html; charset=utf-8');
    header('Cache-Control: no-store');
    readfile(__DIR__ . '/admin.html');
    exit;
}
if (str_starts_with($path, '/admin/api')) {
    h_admin($method, substr($path, strlen('/admin/api')));
}

fail('Not found', 404);
