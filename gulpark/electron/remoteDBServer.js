function registerRemoteDbRoutes(server, mysqlService) {
    const router = require("express").Router();

    // Retrieve all documents
    router.post("/allDocs", async (req, res) => {
        try {
            const result = await mysqlService.allDocs(req.body || {});
            res.json(result);
        } catch (error) {
            console.error("Remote allDocs error:", error);
            res.status(500).json({ error: error.message });
        }
    });

    // Retrieve one document
    router.post("/get", async (req, res) => {
        try {
            const { id, options = {} } = req.body || {};

            if (!id) {
                return res.status(400).json({ error: "Document ID is required" });
            }

            const result = await mysqlService.get(id, options);
            res.json(result);
        } catch (error) {
            console.error("Remote get error:", error);

            if (error.status === 404 || error.code === "NOT_FOUND") {
                return res.status(404).json({ error: "Document not found" });
            }

            res.status(500).json({ error: error.message });
        }
    });

    // Save one document
    router.post("/put", async (req, res) => {
        try {
            const result = await mysqlService.put(req.body);
            res.json(result);
        } catch (error) {
            console.error("Remote put error:", error);
            res.status(500).json({ error: error.message });
        }
    });

    // Save multiple documents
    router.post("/putMany", async (req, res) => {
        try {
            const docs = req.body;

            if (!Array.isArray(docs)) {
                return res.status(400).json({ error: "Expected an array of documents" });
            }

            const result = await mysqlService.putMany(docs);
            res.json(result);
        } catch (error) {
            console.error("Remote putMany error:", error);
            res.status(500).json({ error: error.message });
        }
    });

    // Remove one document
    router.post("/remove", async (req, res) => {
        try {
            const result = await mysqlService.remove(req.body);
            res.json(result);
        } catch (error) {
            console.error("Remote remove error:", error);
            res.status(500).json({ error: error.message });
        }
    });

    // Basic connection test
    router.get("/health", async (_req, res) => {
        try {
            await mysqlService.pool.query("SELECT 1");
            res.json({
                success: true,
                message: "Remote database API is connected"
            });
        } catch (error) {
            console.error("Remote database health check failed:", error);
            res.status(500).json({
                success: false,
                message: "Database connection failed"
            });
        }
    });

    server.use("/api/db", router);
}

module.exports = { registerRemoteDbRoutes };
