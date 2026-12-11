<?php
// Edit this file before going live. Keep it private (src/ is blocked by .htaccess).
return [
    'timezone'        => 'Africa/Nairobi',

    // Storage. Best practice: move "storage" ABOVE your public web folder and update these paths.
    'db_path'         => __DIR__ . '/../storage/gulpark.sqlite',
    'upload_dir'      => __DIR__ . '/../storage/uploads',

    // CHANGE BOTH. Long random strings (e.g. run: php -r "echo bin2hex(random_bytes(24));")
    'secret'          => 'CHANGE-ME-random-secret-for-signing-receipt-links',
    'admin_token'     => 'CHANGE-ME-admin-token',

    // Phase 1 booking window (Kenya time) and earliest allowed rental start month.
    'booking_open'    => '2026-11-16 00:00:00',
    'booking_close'   => '2026-12-20 23:59:59',
    'min_start'       => '2026-12',

    'hold_minutes'    => 30,          // how long a reserved room is held while paying
    'rent_single'     => 20000,       // KSh per semester for ONE occupant (2 occupants = double). SET THIS.
    'deposit_percent' => 75,
    'terms_version'   => 'semester-75-25',

    // Rooms seeded the first time the database is created (rename to your real room names).
    'rooms'           => array_map(fn($n) => "Room $n", range(1, 18)),

    'require_documents' => true,      // Student: admission letter + student ID. Working: national ID.
    'max_upload_bytes'  => 5 * 1024 * 1024,

    // Email (PHP mail()). Turn on once your host's mail works.
    'mail_enabled'    => false,
    'mail_from'       => 'no-reply@example.com',
    'owner_email'     => '',          // optional: owner gets a message for each new application

    'counties' => ['Baringo','Bomet','Bungoma','Busia','Elgeyo-Marakwet','Embu','Garissa','Homa Bay','Isiolo','Kajiado','Kakamega','Kericho','Kiambu','Kilifi','Kirinyaga','Kisii','Kisumu','Kitui','Kwale','Laikipia','Lamu','Machakos','Makueni','Mandera','Marsabit','Meru','Migori','Mombasa',"Murang'a",'Nairobi','Nakuru','Nandi','Narok','Nyamira','Nyandarua','Nyeri','Samburu','Siaya','Taita-Taveta','Tana River','Tharaka-Nithi','Trans Nzoia','Turkana','Uasin Gishu','Vihiga','Wajir','West Pokot'],
];
