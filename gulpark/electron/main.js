const { app, BrowserWindow, ipcMain, dialog } = require("electron");
const { registerRemoteDbRoutes } = require("./remoteDBServer");
const express = require("express");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { randomUUID } = require("crypto");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

const { createMysqlDbService } = require("./mysqlDb");

// --------------------------------------------------
// Paths
// --------------------------------------------------

const documentsPath = app.getPath("documents");

const appRoot =
    process.env.APP_ROOT ||
    path.join(documentsPath, "pos");

const appDataPath = path.join(appRoot, "AppData");
const assetsPath = path.join(appRoot, "assets");
const backupDir = path.join(documentsPath, "Backups");

fs.mkdirSync(appRoot, { recursive: true });
fs.mkdirSync(appDataPath, { recursive: true });
fs.mkdirSync(backupDir, { recursive: true });

app.setPath("userData", appDataPath);

// --------------------------------------------------
// MySQL Configuration
// --------------------------------------------------

const mysqlConfig = {
    host: process.env.MYSQL_HOST || "192.168.100.83",
    port: Number(process.env.MYSQL_PORT || 5432),
    database: process.env.MYSQL_DATABASE || "gulpark",
    user: process.env.MYSQL_USER || "postgres",
    password: process.env.MYSQL_PASSWORD || "benn6015",
    connectionLimit: Number(process.env.MYSQL_POOL_MAX || 20),
    connectTimeout: 5000
};

const mysqlService = createMysqlDbService(mysqlConfig);

// --------------------------------------------------
// MySQL Backup
// --------------------------------------------------

function resolveMysqlDumpPath() {

    const configuredPath = process.env.MYSQL_DUMP_PATH?.trim();

    if (configuredPath) {
        if (
            (path.isAbsolute(configuredPath) || /[\\/]/.test(configuredPath)) &&
            !fs.existsSync(configuredPath)
        ) {
            throw new Error(
                `MYSQL_DUMP_PATH does not exist: ${configuredPath}`
            );
        }

        return configuredPath;
    }

    if (process.platform === "win32") {
        const programFilesRoots = [
            process.env.ProgramFiles,
            process.env.ProgramW6432,
            process.env["ProgramFiles(x86)"]
        ].filter(Boolean);
        const installRoots = programFilesRoots.flatMap((programFiles) => [
            path.join(programFiles, "MySQL"),
            path.join(programFiles, "MariaDB")
        ]);

        const installations = [];

        for (const root of new Set(installRoots)) {
            if (!fs.existsSync(root)) continue;

            const installationsInRoot = fs.readdirSync(root, {
                withFileTypes: true
            })
                .filter((entry) =>
                    entry.isDirectory()
                )
                .map((entry) => ({
                    version: entry.name.match(/\d+(?:\.\d+)*/)?.[0] || "0",
                    executable: path.join(
                        root,
                        entry.name,
                        "bin",
                        "mysqldump.exe"
                    )
                }));

            installations.push(
                ...installationsInRoot
            );
        }

        installations.sort((left, right) => {
            const leftParts = left.version.split(".").map(Number);
            const rightParts = right.version.split(".").map(Number);
            const partCount = Math.max(leftParts.length, rightParts.length);

            for (let index = 0; index < partCount; index += 1) {
                const difference =
                    (rightParts[index] || 0) - (leftParts[index] || 0);
                if (difference) return difference;
            }

            return 0;
        });

        const installedExecutable = installations.find(({ executable }) =>
            fs.existsSync(executable)
        )?.executable;

        if (installedExecutable) return installedExecutable;
    }

    return process.platform === "win32" ? "mysqldump.exe" : "mysqldump";
}

async function createMysqlBackup() {

    const timestamp = new Date()
        .toISOString()
        .replace(/[:.]/g, "-");

    const backupPath = path.join(
        backupDir,
        `pos-${timestamp}.sql`
    );

    const args = [
        "--host", mysqlConfig.host,
        "--port", String(mysqlConfig.port),
        "--user", mysqlConfig.user,
        "--single-transaction",
        "--skip-lock-tables",
        "--no-tablespaces",
        "--result-file", backupPath,
        mysqlConfig.database
    ];

    try {

        await execFileAsync(resolveMysqlDumpPath(), args, {
            windowsHide: true,
            timeout: 120000,
            env: {
                ...process.env,
                MYSQL_PWD: mysqlConfig.password
            }
        });

        console.log("MySQL backup created:", backupPath);

        return backupPath;

    } catch (error) {

        if (fs.existsSync(backupPath)) {
            fs.unlinkSync(backupPath);
        }

        if (error.code === "ENOENT") {
            error.message =
                `MySQL mysqldump was not found. Install the MySQL command-line tools, ` +
                `add their bin folder to PATH, or set MYSQL_DUMP_PATH to the full path of mysqldump. ` +
                error.message;
        }

        console.error("MySQL backup failed:", error.message);

        throw error;
    }
}

// Prevent overlapping backups
let backupRunning = false;

async function performMysqlBackup() {

    if (backupRunning) {
        console.log("Backup already running. Skipping.");
        return false;
    }

    backupRunning = true;

    try {
        await createMysqlBackup();
        return true;

    } catch (error) {
        console.error("MySQL backup error:", error);
        return false;

    } finally {
        backupRunning = false;
    }
}

// --------------------------------------------------
// Express Server
// --------------------------------------------------

let expressServer;
let mainWindow;
let webUrl;
let loadingWindow;
let loadTimeout;
let backupInterval;

function startServer() {
    return new Promise((resolve, reject) => {
        const server = express();

        // Allow JSON requests
        server.use(express.json({ limit: "10mb" }));

        // Register remote database routes using the EXISTING mysqlService
        registerRemoteDbRoutes(server, mysqlService);

        // Serve your existing frontend
        server.use(express.static(appRoot));

        expressServer = server.listen(8080, "127.0.0.1", () => {
            webUrl = "http://127.0.0.1:8080";
            console.log("Server started:", webUrl);
            resolve();
        });

        expressServer.on("error", reject);
    });
}

// --------------------------------------------------
// Loading Screen
// --------------------------------------------------

function showLoadingScreen() {

    loadingWindow = new BrowserWindow({

        width: 460,
        height: 300,
        resizable: false,
        frame: false,
        alwaysOnTop: true,
        autoHideMenuBar: true,

        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false
        }

    });

    loadingWindow.loadURL(
        "data:text/html," +
        encodeURIComponent(`
        <!doctype html>
        <html>
        <head>
        <meta charset="utf-8">
        <style>
            * { box-sizing:border-box }
            body {
                margin:0;
                padding:42px;
                font:15px 'Segoe UI',sans-serif;
                color:#243044;
                background:#fff;
            }
            h2 { margin:0 0 12px;font-size:22px }
            p { color:#667085;line-height:1.5 }
            .spinner {
                width:28px;height:28px;
                border:3px solid #e4e7ec;
                border-top-color:#2563eb;
                border-radius:50%;
                animation:spin 1s linear infinite;
                margin:22px 0;
            }
            @keyframes spin {
                to { transform:rotate(360deg) }
            }
            #error { display:none;color:#b42318 }
            .actions { display:none;margin-top:22px }
            .actions a {
                display:inline-block;
                margin-right:10px;
                padding:10px 14px;
                border-radius:6px;
                background:#2563eb;
                color:#fff;
                text-decoration:none;
            }
            .actions a.secondary {
                background:#eef2f6;
                color:#243044;
            }
        </style>
        </head>
        <body>
            <h2 id="title">Starting POS</h2>
            <p id="message">Preparing the application...</p>
            <div class="spinner" id="spinner"></div>
            <p id="error"></p>

            <div class="actions" id="actions">
                <a class="secondary" href="bosco://restart">Restart app</a>
            </div>
        </body>
        </html>
        `)
    );

    loadingWindow.webContents.on("will-navigate", (event, url) => {

        if (!url.startsWith("bosco://")) return;

        event.preventDefault();

        if (url.startsWith("bosco://restart")) {

            app.relaunch();
            app.exit(0);

        } else if (url.startsWith("bosco://reload")) {

            clearTimeout(loadTimeout);

            updateLoadingScreen(
                "Reloading POS",
                "Reloading the POS application..."
            );

            loadPos();

        }

    });

}

function updateLoadingScreen(title, message, failed = false) {

    if (!loadingWindow || loadingWindow.isDestroyed()) return;

    const safely = value => JSON.stringify(value);

    loadingWindow.webContents.executeJavaScript(`
        document.getElementById('title').textContent =
            ${safely(title)};

        document.getElementById('message').textContent =
            ${safely(message)};

        document.getElementById('error').textContent =
            ${safely(failed ? message : '')};

        document.getElementById('error').style.display =
            ${safely(failed ? 'block' : 'none')};

        document.getElementById('spinner').style.display =
            ${safely(failed ? 'none' : 'block')};

        document.getElementById('actions').style.display =
            ${safely(failed ? 'block' : 'none')};
    `).catch(() => { });

}

// --------------------------------------------------
// Load POS
// --------------------------------------------------

function loadPos() {

    console.log("loadPos URL:", webUrl);
    console.log("loadPos type:", typeof webUrl);

    if (!mainWindow || mainWindow.isDestroyed()) return;

    updateLoadingScreen(
        "Loading POS",
        "Loading POS files and data..."
    );

    clearTimeout(loadTimeout);

    loadTimeout = setTimeout(() => {

        updateLoadingScreen(
            "POS is taking longer than expected",
            "The POS did not finish loading. You can reload the POS or restart the app.",
            true
        );

    }, 45000);

    mainWindow.loadURL(webUrl).catch(error => {

        updateLoadingScreen(
            "Could not load POS",
            error.message || "The POS failed to load.",
            true
        );

    });

}

// --------------------------------------------------
// Browser Window
// --------------------------------------------------

function createWindow() {

    mainWindow = new BrowserWindow({

        width: 1400,
        height: 900,
        show: false,
        autoHideMenuBar: true,

        icon: path.join(assetsPath, "icon.ico"),

        webPreferences: {

            preload: path.join(__dirname, "preload.js"),

            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: false

        }

    });

    mainWindow.webContents.on(
        "did-fail-load",
        (_, errorCode, errorDescription) => {

            console.error(
                "Failed to load:",
                errorCode,
                errorDescription
            );

            updateLoadingScreen(
                "Could not load POS",
                `${errorDescription} (${errorCode})`,
                true
            );

        }
    );

    mainWindow.webContents.once("did-finish-load", () => {

        clearTimeout(loadTimeout);

        updateLoadingScreen(
            "Loading POS data",
            "The application is ready; finishing initial POS setup..."
        );

        setTimeout(() => {

            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.show();
            }

            if (loadingWindow && !loadingWindow.isDestroyed()) {
                loadingWindow.close();
            }

        }, 3000);

    });

    loadPos();

}

// --------------------------------------------------
// Hard Refresh
// --------------------------------------------------

async function hardRefreshApp() {

    if (!mainWindow || mainWindow.isDestroyed()) {
        console.log("Cannot refresh: main window does not exist.");
        return;
    }

    try {

        const session = mainWindow.webContents.session;

        await session.clearStorageData({
            storages: [
                "serviceworkers",
                "cachestorage"
            ]
        });

        await session.clearCache();

        mainWindow.webContents.reloadIgnoringCache();

    } catch (err) {

        console.error("Hard refresh failed:", err);

        mainWindow.webContents.reload();

    }

}

// --------------------------------------------------
// Ensure POS files exist
// --------------------------------------------------

const indexFile = path.join(appRoot, "index.html");

function checkAppFiles() {

    if (!fs.existsSync(indexFile)) {

        console.error("index.html not found.");
        console.error("Expected:", indexFile);

        return false;

    }

    return true;

}

// --------------------------------------------------
// Electron Startup
// --------------------------------------------------

app.whenReady().then(async () => {

    try {

        showLoadingScreen();

        if (!checkAppFiles()) {

            updateLoadingScreen(
                "POS files not found",
                `Expected to find ${indexFile}. Copy your POS website into the Documents\\gulpark folder.`,
                true
            );

            return;

        }

        // 1. Initialize MySQL
        console.log("Connecting to MySQL...");

        await mysqlService.initialize();

        // 2. Start local static server
        await startServer();

        // 3. Open POS
        createWindow();

        // 4. Automated MySQL backups
        backupInterval = setInterval(() => {

            performMysqlBackup();

        }, 60 * 60 * 1000);

    } catch (err) {

        console.error("Application startup failed:", err);

        updateLoadingScreen(
            "Could not start POS",
            err.message || "MySQL connection failed.",
            true
        );

    }

});

// --------------------------------------------------
// App Activation
// --------------------------------------------------

app.on("activate", () => {

    if (BrowserWindow.getAllWindows().length === 0) {

        if (webUrl) {
            createWindow();
        }

    }

});

// --------------------------------------------------
// Shutdown
// --------------------------------------------------

let shuttingDown = false;

app.on("before-quit", (event) => {

    if (shuttingDown) return;

    event.preventDefault();

    shuttingDown = true;

    clearInterval(backupInterval);
    clearTimeout(loadTimeout);

    (async () => {

        try {

            if (expressServer) {
                await new Promise(resolve => {
                    expressServer.close(resolve);
                });
            }

            // Final MySQL backup
            await performMysqlBackup();

        } catch (error) {

            console.error("Shutdown backup failed:", error);

        } finally {

            try {
                await mysqlService.close();
            } catch (error) {
                console.error("MySQL shutdown failed:", error);
            }

            app.exit(0);

        }

    })();

});

app.on("window-all-closed", () => {

    if (process.platform !== "darwin") {
        app.quit();
    }

});

// --------------------------------------------------
// IPC - MySQL
// Keep existing preload.js channels unchanged
// --------------------------------------------------

ipcMain.handle("bosco:db:allDocs", async (_event, options = {}) => {

    return await mysqlService.allDocs(options);

});

ipcMain.handle("bosco:db:get", async (_event, id, options = {}) => {

    return await mysqlService.get(id, options);

});

ipcMain.handle("bosco:db:put", async (_event, doc) => {

    return await mysqlService.put(doc);

});

ipcMain.handle("bosco:db:putMany", async (_event, docs) => {

    return await mysqlService.putMany(docs);

});

ipcMain.handle("bosco:db:remove", async (_event, doc) => {

    return await mysqlService.remove(doc);

});

ipcMain.handle("bosco:db:destroy", async () => {

    return await mysqlService.destroy();

});

ipcMain.handle("bosco:db:resetDb", async () => {

    return await mysqlService.resetDb();

});

ipcMain.handle("bosco:app:hardRefresh", async () => {

    await hardRefreshApp();

    return true;

});

// --------------------------------------------------
// Printing
// --------------------------------------------------

const { print: printPdf } = require("pdf-to-printer");
const RECEIPT_WIDTH_MM = 72;

const getInstalledPrinterNames = async () => {
    const printerWindow = BrowserWindow.getAllWindows().find(
        (window) => !window.isDestroyed()
    );
    if (!printerWindow) {
        throw new Error("Cannot query printers before the application window is ready.");
    }

    const printers = await printerWindow.webContents.getPrintersAsync();
    if (!Array.isArray(printers)) {
        throw new Error("The printer service returned an invalid printer list.");
    }

    return printers
        .map((printer) => typeof printer?.name === "string" ? printer.name.trim() : "")
        .filter(Boolean);
};

ipcMain.handle("get-printers", async () => {

    return await getInstalledPrinterNames();

});

ipcMain.handle("bosco:print", async (_event, payload) => {

    let tmpPath;
    let fileDescriptor;

    try {
        const { base64, height, printer } =
            payload && typeof payload === "object" ? payload : {};
        if (typeof base64 !== "string" || !base64.trim()) {
            throw new Error("The receipt PDF data is missing.");
        }
        if (!Number.isFinite(Number(height)) || Number(height) <= RECEIPT_WIDTH_MM) {
            throw new Error(
                `The receipt PDF height must exceed its ${RECEIPT_WIDTH_MM}mm width.`
            );
        }

        if (printer !== undefined && (typeof printer !== "string" || !printer.trim())) {
            throw new Error("A printer name was provided but is empty or invalid.");
        }
        const requestedPrinter = typeof printer === "string" ? printer.trim() : "";
        let printerToUse;

        if (requestedPrinter) {
            const installedPrinters = await getInstalledPrinterNames();
            printerToUse = installedPrinters.find(
                (name) => name.toLowerCase() === requestedPrinter.toLowerCase()
            );
            if (!printerToUse) {
                throw new Error(
                    `Printer "${requestedPrinter}" is not available on this computer. Refresh the printer list and choose an installed queue.`
                );
            }
        }

        const pdfBuffer = Buffer.from(base64, "base64");
        if (pdfBuffer.length < 5 || pdfBuffer.toString("ascii", 0, 5) !== "%PDF-") {
            throw new Error("The receipt data is not a valid PDF.");
        }

        tmpPath = path.join(os.tmpdir(), `receipt-${randomUUID()}.pdf`);
        fileDescriptor = fs.openSync(tmpPath, "wx");
        fs.writeFileSync(fileDescriptor, pdfBuffer);
        fs.closeSync(fileDescriptor);
        fileDescriptor = undefined;

        await printPdf(tmpPath, {

            printer: printerToUse,

            scale: "noscale",

            monochrome: true,

            copies: 1

        });

        return { success: true };

    } catch (err) {

        console.error("Print failed:", err);

        return {
            success: false,
            error: err.message
        };

    } finally {

        if (fileDescriptor !== undefined) {
            fs.closeSync(fileDescriptor);
        }
        if (tmpPath && fs.existsSync(tmpPath)) {
            try {
                fs.unlinkSync(tmpPath);
            } catch (error) {
                console.error("Temporary PDF cleanup failed:", error);
            }
        }

    }

});

// --------------------------------------------------
// IPC - MySQL Backup
// --------------------------------------------------

ipcMain.handle("bosco:backup:create", async () => {

    const backupPath = await createMysqlBackup();

    return {
        success: true,
        path: backupPath
    };

});

// --------------------------------------------------
// IPC - Legacy SQLite Backup Import
// --------------------------------------------------

ipcMain.handle("bosco:backup:restore", async () => {

    const result = await dialog.showOpenDialog(mainWindow, {

        title: "Import Legacy SQLite Backup",

        properties: ["openFile"],

        filters: [
            {
                name: "SQLite Backup",
                extensions: ["sqlite", "db"]
            }
        ]

    });

    if (result.canceled || !result.filePaths.length) {

        return { canceled: true };

    }

    const backupPath = result.filePaths[0];

    console.log("Importing SQLite backup:", backupPath);

    const mergeResult = await mysqlService.mergeBackup(backupPath);

    return {
        canceled: false,
        ...mergeResult
    };

});
