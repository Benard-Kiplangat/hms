<?php
// Run every minute from cPanel Cron Jobs:
//   * * * * * /usr/local/bin/php /home/YOURUSER/path/to/gulpark/cron.php
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }

require __DIR__ . '/src/lib.php';
require __DIR__ . '/src/db.php';
date_default_timezone_set(cfg('timezone'));

$now = time();

// 1) Release holds whose timer ran out and which never became an application.
$released = q_run("UPDATE rooms SET status = 'vacant', held_by = NULL, held_until = NULL, held_occupants = NULL
                   WHERE status = 'held' AND held_until < ?", [$now]);

// 2) Tidy expired rate-limit counters.
q_run('DELETE FROM rate_limits WHERE window_start < ?', [$now - 86400]);

// 3) Retry unsent emails from the last day (if mail is enabled).
if (cfg('mail_enabled')) {
    foreach (q_all('SELECT * FROM outbox WHERE sent_at IS NULL AND created_at > ? LIMIT 20', [$now - 86400]) as $m) {
        $headers = 'From: Gulpark Annex Rentals <' . cfg('mail_from') . ">\r\nContent-Type: text/plain; charset=UTF-8";
        if (@mail($m['to_addr'], $m['subject'], $m['body'], $headers)) q_run('UPDATE outbox SET sent_at = ? WHERE id = ?', [$now, $m['id']]);
    }
}

if ($released) echo "Released $released expired hold(s)\n";
