import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import './index.css';
import { HashRouter } from "react-router-dom";
import { AuthProvider } from "./context/AuthContext";
import ErrorBoundary from "./components/ErrorBoundary";
import { BusinessConfigProvider } from "./config";

ReactDOM.createRoot(document.getElementById("root")).render(
  <ErrorBoundary>
    <HashRouter>
      <AuthProvider>
        <BusinessConfigProvider>
          <App />
        </BusinessConfigProvider>
      </AuthProvider>
    </HashRouter>
  </ErrorBoundary>
);
