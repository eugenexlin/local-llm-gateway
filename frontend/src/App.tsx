import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  Outlet,
} from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { APIKeyProvider } from "./context/APIKeyContext";
import { ChatProvider } from "./context/ChatContext";
import { ThemeContextProvider } from "./context/ThemeContext";
import { ServerProvider } from "./context/ServerContext";
import Dashboard from "./pages/Dashboard";
import APIKeys from "./pages/APIKeys";
import ServerStats from "./pages/ServerStats";
import FlexTelemetry from "./pages/FlexTelemetry";
import AraStudio from "./pages/AraStudio";
import Models from "./pages/Models";
import ChatPage from "./pages/ChatPage";
import ImageStudio from "./pages/ImageStudio";
import PhotoEditorPage from "./pages/PhotoEditorPage";
import Login from "./pages/Login";
import AuthCallback from "./pages/AuthCallback";
import MainLayout from "./components/layout/MainLayout";

interface PrivateRouteProps {
  children?: React.ReactNode;
}

interface PublicRouteProps {
  children?: React.ReactNode;
}

function PrivateRoute({ children }: PrivateRouteProps) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  return user ? children || <Outlet /> : <Navigate to="/login" replace />;
}

function PublicRoute({ children }: PublicRouteProps) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  return user ? <Navigate to="/chat" replace /> : children;
}

function RootRoute({ children }: { children: React.ReactNode }) {
  const { loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  return children;
}

function NotFoundRoute() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  return user ? (
    <Navigate to="/chat" replace />
  ) : (
    <Navigate to="/login" replace />
  );
}

function AppContent() {
  const { user } = useAuth();

  return (
    <ThemeContextProvider userId={user?.id ?? null}>
      <Routes>
        <Route
          path="/login"
          element={
            <PublicRoute>
              <Login />
            </PublicRoute>
          }
        />
        <Route
          path="/authcallback"
          element={
            <RootRoute>
              <AuthCallback />
            </RootRoute>
          }
        />
        <Route
          path="/"
          element={
            <PrivateRoute>
              <ServerProvider>
                <APIKeyProvider>
                  <ChatProvider>
                    <MainLayout>
                      <Outlet />
                    </MainLayout>
                  </ChatProvider>
                </APIKeyProvider>
              </ServerProvider>
            </PrivateRoute>
          }
        >
          <Route index element={<Navigate to="/chat" replace />} />
          <Route path="/usage" element={<Dashboard />} />
          <Route path="/api-keys" element={<APIKeys />} />
          <Route path="/server-stats" element={<ServerStats />} />
          <Route path="/flex-telemetry" element={<FlexTelemetry />} />
          <Route path="/ara-studio" element={<AraStudio />} />
          <Route path="/models" element={<Models />} />
          <Route path="/chat" element={<ChatPage />} />
          <Route path="/gallery" element={<ImageStudio />} />
          <Route path="/gallery/trash" element={<ImageStudio />} />
          <Route path="/gallery/view/:assetId" element={<ImageStudio />} />
          <Route path="/gallery/trash/view/:assetId" element={<ImageStudio />} />
          <Route path="/gallery/edit/:assetId" element={<PhotoEditorPage />} />
          {/* Backwards-compatible redirects from legacy /images and /videos URLs */}
          <Route path="/images" element={<Navigate to="/gallery" replace />} />
          <Route path="/images/trash" element={<Navigate to="/gallery/trash" replace />} />
          <Route path="/images/view/:assetId" element={<ImageStudio />} />
          <Route path="/images/trash/view/:assetId" element={<ImageStudio />} />
          <Route path="/images/edit/:assetId" element={<PhotoEditorPage />} />
          <Route path="/videos" element={<Navigate to="/gallery" replace />} />
          <Route path="/videos/trash" element={<Navigate to="/gallery/trash" replace />} />
        </Route>
        <Route path="*" element={<NotFoundRoute />} />
      </Routes>
    </ThemeContextProvider>
  );
}

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
