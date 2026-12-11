<?php
function db(): PDO
{
    static $pdo = null;
    if ($pdo) return $pdo;

    $path = cfg('db_path');
    if (!is_dir(dirname($path))) @mkdir(dirname($path), 0750, true);

    $pdo = new PDO('sqlite:' . $path);
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    $pdo->exec('PRAGMA busy_timeout = 8000');
    $pdo->exec('PRAGMA foreign_keys = ON');
    try { $pdo->exec('PRAGMA journal_mode = WAL'); } catch (Throwable $e) { /* some hosts disallow WAL */ }

    migrate($pdo);
    return $pdo;
}

function migrate(PDO $pdo): void
{
    $v = (int)$pdo->query('PRAGMA user_version')->fetchColumn();
    if ($v >= 1) return;

    $pdo->exec("
    CREATE TABLE rooms (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        rent_single INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'vacant' CHECK (status IN ('vacant','held','booked','occupied')),
        offered_online INTEGER NOT NULL DEFAULT 1,
        held_by TEXT,
        held_until INTEGER,
        held_occupants INTEGER
    );
    CREATE TABLE applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reference TEXT NOT NULL UNIQUE,
        session_id TEXT NOT NULL,
        room_id INTEGER NOT NULL REFERENCES rooms(id),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled','moved_in')),
        payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','partial','paid')),
        applicant_type TEXT NOT NULL,
        occupants INTEGER NOT NULL,
        start_month TEXT NOT NULL,
        total_amount INTEGER NOT NULL,
        payment_choice TEXT NOT NULL,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        phone_key TEXT NOT NULL,
        id_number TEXT NOT NULL,
        email TEXT NOT NULL,
        data TEXT NOT NULL,
        notes TEXT,
        terms_version TEXT NOT NULL,
        terms_accepted_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX idx_app_session ON applications(session_id, room_id);
    CREATE INDEX idx_app_phone ON applications(phone_key);
    CREATE TABLE payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        application_id INTEGER NOT NULL REFERENCES applications(id),
        kind TEXT NOT NULL CHECK (kind IN ('deposit','full','balance')),
        mpesa_code TEXT NOT NULL UNIQUE,
        amount_expected INTEGER NOT NULL,
        amount_received INTEGER,
        status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','verified','rejected')),
        reject_reason TEXT,
        submitted_at INTEGER NOT NULL,
        verified_at INTEGER,
        verified_by TEXT
    );
    CREATE TABLE documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        application_id INTEGER NOT NULL REFERENCES applications(id),
        kind TEXT NOT NULL,
        original_name TEXT NOT NULL,
        stored_name TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        number TEXT UNIQUE,
        application_id INTEGER NOT NULL REFERENCES applications(id),
        kind TEXT NOT NULL CHECK (kind IN ('ack','final')),
        issued_at INTEGER NOT NULL
    );
    CREATE TABLE audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        entity TEXT,
        entity_id INTEGER,
        detail TEXT,
        at INTEGER NOT NULL
    );
    CREATE TABLE rate_limits (
        k TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        hits INTEGER NOT NULL
    );
    CREATE TABLE outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        to_addr TEXT NOT NULL,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        sent_at INTEGER
    );
    ");

    $ins = $pdo->prepare('INSERT INTO rooms(name, rent_single) VALUES (?, ?)');
    foreach (cfg('rooms') as $name) $ins->execute([$name, cfg('rent_single')]);

    $pdo->exec('PRAGMA user_version = 1');
}

/* Small query helpers */
function q_all(string $sql, array $args = []): array
{
    $st = db()->prepare($sql);
    $st->execute($args);
    return $st->fetchAll();
}

function q_one(string $sql, array $args = []): ?array
{
    $st = db()->prepare($sql);
    $st->execute($args);
    $r = $st->fetch();
    return $r === false ? null : $r;
}

function q_run(string $sql, array $args = []): int
{
    $st = db()->prepare($sql);
    $st->execute($args);
    return $st->rowCount();
}
