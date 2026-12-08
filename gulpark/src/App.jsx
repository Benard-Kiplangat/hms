import React, { useEffect, useState } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import POS from './pages/POS';
import Milk from './pages/Milk';
import Butchery from './pages/Butchery';
import Stock from './pages/Stock';
import Production from './pages/Production';
import Reconciliation from './pages/Reconciliation';
import Sales from './pages/Sales';
import Purchase from './pages/Purchase';
import KDS from './pages/KDS';
import Departments from './pages/Departments';
import Customers from './pages/Customers';
import Users from './pages/Users';
import UserLogin from './components/UserLogin';
import Navbar from './components/Navbar';
import { useAuth } from './context/AuthContext';
import BusinessSettings from './pages/BusinessSettings';
import { Capacitor } from '@capacitor/core';
import { saveDatabaseBackup } from './utils/databaseBackup';
import './index.css';

const DATABASE_BACKUP_INTERVAL_MS = 60 * 60 * 1000;

function RequireAuth({ children }) {
  const { currentUser, loading } = useAuth();
  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[50vh] text-slate-500 font-medium">
        <div className="animate-spin mr-2">🛠️</div> Loading your POS system...
      </div>
    );
  }
  return currentUser ? children : <Navigate to="/login" replace />;
}

function PermissionRoute({ permission, children }) {
  const { currentUser, loading } = useAuth();
  if (loading) return null;
  if (!currentUser) return <Navigate to="/login" replace />;
  if (!currentUser.canView?.[permission]) {
    return (
      <div className="p-8 text-center font-medium text-slate-600">
        Your role does not have permission to view this page.
      </div>
    );
  }
  return children;
}

export default function App() {
  const { currentUser } = useAuth();
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);

  // Online sales sync is intentionally disabled; terminals use the shared database.
  /*
  useEffect(() => {
    if (!SYNC_ENABLED) return undefined;

    let timer = null;
    let stopped = false;
    let syncing = false;

    const scheduleNextSync = () => {
      if (stopped) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(runSync, SALES_SYNC_INTERVAL_MS);
    };

    const runSync = async () => {
      if (stopped || syncing) return;
      if (!navigator.onLine || document.visibilityState === 'hidden') {
        scheduleNextSync();
        return;
      }

      syncing = true;
      try {
        await syncSales({ bCode: businessCode });
      } catch (error) {
        console.error('Automatic sales synchronization failed:', error);
      } finally {
        syncing = false;
        scheduleNextSync();
      }
    };

    const wakeSync = () => {
      if (!navigator.onLine || document.visibilityState === 'hidden') return;
      if (timer) window.clearTimeout(timer);
      runSync();
    };

    runSync();
    window.addEventListener('online', wakeSync);
    document.addEventListener('visibilitychange', wakeSync);

    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      window.removeEventListener('online', wakeSync);
      document.removeEventListener('visibilitychange', wakeSync);
    };
  }, [businessCode]);
  */

  useEffect(() => {
    const updateViewportWidth = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', updateViewportWidth);
    return () => window.removeEventListener('resize', updateViewportWidth);
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return undefined;

    let lastBackupAt = Date.now();
    let backupInProgress = false;
    const createBackup = async () => {
      if (backupInProgress) return;
      backupInProgress = true;
      try {
        await saveDatabaseBackup();
        lastBackupAt = Date.now();
      } catch (error) {
        console.error('Automatic database backup failed:', error);
      } finally {
        backupInProgress = false;
      }
    };
    const checkBackupInterval = () => {
      if (Date.now() - lastBackupAt >= DATABASE_BACKUP_INTERVAL_MS) {
        createBackup();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        createBackup();
      }
    };

    const intervalId = window.setInterval(checkBackupInterval, 60 * 1000);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  return (
    <div
      className="flex flex-col"
    >
      {currentUser && <Navbar />}
      <main className="flex-1 min-w-0 sm:p-1 p-4 lg:flex justify-center max-w-7xl mx-auto w-full">
        <Routes>
          <Route path="/login" element={<UserLogin />} />
          <Route path="/" element={<RequireAuth><PermissionRoute permission="pos"><POS /></PermissionRoute></RequireAuth>} />
          <Route path="/milk" element={<RequireAuth><PermissionRoute permission="milk"><Milk /></PermissionRoute></RequireAuth>} />
          <Route path="/butchery" element={<RequireAuth><PermissionRoute permission="butchery"><Butchery /></PermissionRoute></RequireAuth>} />
          <Route path="/stock" element={<RequireAuth><PermissionRoute permission="stockManagement"><Stock /></PermissionRoute></RequireAuth>} />
          <Route path="/production" element={<RequireAuth><PermissionRoute permission="production"><Production /></PermissionRoute></RequireAuth>} />
          <Route path="/reconciliation" element={<RequireAuth><PermissionRoute permission="reconciliation"><Reconciliation /></PermissionRoute></RequireAuth>} />
          <Route path="/purchase" element={<RequireAuth><PermissionRoute permission="purchases"><Purchase /></PermissionRoute></RequireAuth>} />
          <Route path="/kds" element={<RequireAuth><PermissionRoute permission="production"><KDS /></PermissionRoute></RequireAuth>} />
          <Route path="/departments" element={<RequireAuth><PermissionRoute permission="stockManagement"><Departments /></PermissionRoute></RequireAuth>} />
          <Route path="/customers" element={<RequireAuth><PermissionRoute permission="customers"><Customers /></PermissionRoute></RequireAuth>} />
          <Route path="/sales" element={<RequireAuth><PermissionRoute permission="sales"><Sales /></PermissionRoute></RequireAuth>} />
          <Route path="/users" element={<RequireAuth><PermissionRoute permission="users"><Users /></PermissionRoute></RequireAuth>} />
          <Route path="/settings" element={<RequireAuth><PermissionRoute permission="settings"><BusinessSettings /></PermissionRoute></RequireAuth>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
