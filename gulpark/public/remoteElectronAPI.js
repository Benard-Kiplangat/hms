
(function () {
    if (window.electronAPI) {
        console.log("Using native Electron API");
        return;
    }

    console.log("Using remote browser API");

    const BASE_URL = "/api/db";

    async function request(endpoint, body) {
        const response = await fetch(`${BASE_URL}/${endpoint}`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            const error = new Error(
                data.error || `Request failed (${response.status})`
            );
            error.status = response.status;
            throw error;
        }

        return data;
    }

    function unavailable(method) {
        return Promise.reject(
            new Error(`${method} is unavailable in the browser version`)
        );
    }

    window.electronAPI = {
        // Database
        allDocs: (options = {}) =>
            request("allDocs", options),

        get: (id, options = {}) =>
            request("get", { id, options }),

        put: (doc) =>
            request("put", doc),

        putMany: (docs) =>
            request("putMany", docs),

        remove: (doc) =>
            request("remove", doc),

        // Application
        hardRefresh: () => {
            window.location.reload();
            return Promise.resolve(true);
        },

        // Local Electron-only functionality
        destroy: () => unavailable("destroy"),

        resetDb: () => unavailable("resetDb"),

        printReceipt: (data) => unavailable("printReceipt"),

        getPrinters: () => unavailable("getPrinters"),

        createBackup: () => unavailable("createBackup"),

        restoreBackup: () => unavailable("restoreBackup")
    };
})();
