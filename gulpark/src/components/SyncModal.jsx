import { useState } from "react";
import { syncSales } from "./salesSync";
import { useBusinessConfig } from "../config";

export default function SyncModal({ isOpen, onClose }) {
  const [syncProgress, setSyncProgress] = useState({
    stage: "idle",
    message: "ready to sync",
  });
  const [syncStatus, setSyncStatus] = useState({
    status: "idle",
  });
  
  const { config } = useBusinessConfig();
  const bCode = config.businessCode;
  
  if (!isOpen) return null;

  const handleSyncSales = async () => {
    if (syncStatus.status === "syncing") return;

    try {
      setSyncStatus({ status: "syncing" });
      setSyncProgress({
        stage: "Starting",
        message: "Starting synchonization...",
      })
      await syncSales({
        onProgress: (progress) => {
          setSyncProgress(progress);
        },
        bCode,
      })
      setSyncStatus({
        status: "complete",
        stage: "complete",
        message: "Synchronization completed successfully.",
      })
    } catch (error) {
      setSyncStatus({ status: "error" });
      setSyncProgress({
        stage: "error",
        message: error.message || "Synchronization failed.",
      });
    }
  }

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
            <span>📡 Multi-Device Online Sync</span>
          </h3>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 font-bold p-1 transition-colors"
          >
            ✕
          </button>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span
              className={`text-sm ${syncProgress.stage === "error"
                ? "text-red-600"
                : syncProgress.stage === "complete"
                  ? "text-green-600"
                  : "text-amber-600"
                }`}
            >
              {syncProgress.stage === "complete"
                ? "Completed"
                : syncProgress.stage === "error"
                  ? "Failed"
                  : syncProgress.stage === "idle"
                    ? "Ready"
                    : "In progress"}
            </span>
          </div>

    <p className="text-sm text-gray-600">
       {syncProgress.message}{syncProgress.stage === "complete" ? ` Imported ${syncProgress.downloaded}; Uploaded ${syncProgress.uploaded}; Inserted ${syncProgress.inserted}` : ""}
    </p>

          {syncStatus.status === "syncing" && (
            <div className="h-2 w-full overflow-hidden rounded-full bg-gray-200">
              <div className="h-full w-1/3 animate-pulse rounded-full bg-emerald-500" />
            </div>
          )}

          <button
            type="button"
            onClick={handleSyncSales}
            disabled={syncStatus.status === "syncing"}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {syncStatus.status === "syncing"
              ? "Syncing..."
              : "Sync Now"}
          </button>
        </div>
      </div>
    </div>
  );
}