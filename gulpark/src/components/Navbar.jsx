import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useBusinessConfig } from '../config';

export default function Navbar() {
  const { currentUser, logout } = useAuth();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { config } = useBusinessConfig();

  const navItems = [
    {
      path: '/',
      label: 'POS Checkout',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z" />
        </svg>
      ),
      show: currentUser?.canView.pos,
    },
    {
      path: '/milk',
      label: 'Milk POS',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 6h18M7 6v12a2 2 0 002 2h6a2 2 0 002-2V6M10 10v6M14 10v6" />
        </svg>
      ),
      show: currentUser?.canView.milk,
    },
    {
      path: '/butchery',
      label: 'Butchery POS',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4.2 8.1c2.4-3 7.5-4.8 11.6-3.1 3.4 1.4 5 5.3 3.4 8.5-.8 1.6-2.2 2.8-3.9 3.7-3.9 2.2-9.4 2.1-12.1-.5-2.6-2.4-1.9-6 .9-8.6z" />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12.2 8.4a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z" />
        </svg>
      ),
      show: currentUser?.canView.butchery,
    },
    {
      path: '/stock',
      label: 'Stock Management',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
        </svg>
      ),
      show: currentUser?.canView.stockManagement,
    },
    {
      path: '/production',
      label: 'Kitchen Production',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 3v2m6.364.636-1.414 1.414M21 12h-2M5 12H3m3.05-6.95 1.414 1.414M9 21h6m-7-4h8a2 2 0 002-2v-1a6 6 0 10-12 0v1a2 2 0 002 2z" />
        </svg>
      ),
      show: currentUser?.canView.production,
    },
    {
      path: '/kds',
      label: 'KDS',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17v-2m6 2v-2M9 9h6M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
        </svg>
      ),
      show: currentUser?.canView.production,
    },
    {
      path: '/departments',
      label: 'Departments',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6M9 9h.01M15 9h.01M9 12h.01M15 12h.01" />
        </svg>
      ),
      show: currentUser?.canView.stockManagement,
    },
    {
      path: '/reconciliation',
      label: 'Stock Reconciliation',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      ),
      show: currentUser?.canView.reconciliation,
    },
    {
      path: '/purchase',
      label: 'Purchases & Expenses',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
        </svg>
      ),
      show: currentUser?.canView.purchases,
    },
    {
      path: '/sales',
      label: 'Sales History',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
        </svg>
      ),
      show: currentUser?.canView.sales,
    },
    {
      path: '/customers',
      label: 'Customer Directory',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
        </svg>
      ),
      show: currentUser?.canView.customers,
    },
    {
      path: '/users',
      label: 'User Management',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />
        </svg>
      ),
      show: currentUser?.canView.users,
    },
    {
      path: '/settings',
      label: 'Business Settings',
      icon: (
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.05c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.05 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.05 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.05c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.05c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.05-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.05-2.573c-.94-1.543.826-3.31 2.37-2.37.996.61 2.291.13 2.573-1.05z" />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 12h.01M12 12a2 2 0 100-4 2 2 0 000 4z" />
        </svg>
      ),
      show: currentUser?.canView.settings,
    }
  ];

  return (
    <>
      {/* Top App Bar */}
      <div className="bg-rose-900 text-white flex sm:flex-col items-center justify-between px-4 py-2 sticky top-0 z-40 shadow-md">
        <div className="flex items-center gap-2 font-bold text-xl">
          <span>{config.businessName}</span>
        </div>
        <nav className="flex gap-2 flex">
          {navItems
            .filter(item => item.show)
            .map(item => {
              const isActive = location.pathname === item.path;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  title={item.label}
                  aria-label={item.label}
                  onClick={() => setMobileOpen(false)}
                  className={`flex items-center gap-3 px-1.5 py-1.5 rounded-xl font-medium text-sm transition-all duration-150 ${isActive
                      ? 'text-white shadow-lg shadow-blue-900/30 font-semibold'
                      : 'text-orange-300 hover:bg-orange-800 hover:text-white'
                    }`}
                >
                  <span className={isActive ? 'text-white' : 'text-orange-400 group-hover:text-white'}>
                    {item.icon}
                  </span>
                </Link>
              );
            })
          }
        </nav>
        {/* User Info & Actions */}
        <div className="sm:hidden">
          {currentUser ? (
            <div className="flex items-center justify-between gap-3">
              <div
                onClick={logout}
                className="min-w-24 p-2 text-orange-400 hover:text-orange-400 hover:bg-orange-950/40 rounded-lg transition-colors"
                title="Logout"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white truncate">{currentUser.username}</div>
                  </div>
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                  </svg>
                </div>
              </div>
            </div>
          ) : (
            <Link
              to="/login"
              onClick={() => setMobileOpen(false)}
              className="flex items-center justify-center gap-2 w-full py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-medium transition-colors"
            >
              Sign In
            </Link>
          )}
        </div>
      </div>
    </>
  );
}
