import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from './components/ProtectedRoute';
import { AuthProvider } from './contexts/AuthContext';
import { AdminLayout } from './layouts/AdminLayout';
import { MainLayout } from './layouts/MainLayout';
import { BookingDetailPage } from './pages/BookingDetailPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { MovieDetailPage } from './pages/MovieDetailPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { RegisterPage } from './pages/RegisterPage';
import { SeatSelectionPage } from './pages/SeatSelectionPage';
import { PaymentResultPage } from './pages/PaymentResultPage';
import { MyTicketsPage } from './pages/MyTicketsPage';
import { SettingsPage } from './pages/SettingsPage';
import { AdminMoviesPage } from './pages/admin/AdminMoviesPage';
import { AdminShowtimesPage } from './pages/admin/AdminShowtimesPage';
import { ThemeProvider } from './styles/ThemeContext';

/**
 * Root component cấu hình ThemeProvider, AuthProvider và React Router.
 */
function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<MainLayout />}>
              <Route path="/" element={<HomePage />} />
              <Route path="/movies/:slug" element={<MovieDetailPage />} />
              <Route path="/showtimes/:id/seats" element={<SeatSelectionPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/payment/result" element={<PaymentResultPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/my-tickets" element={<ProtectedRoute requiredRole="Customer"><MyTicketsPage /></ProtectedRoute>} />
              <Route
                path="/bookings/:id"
                element={
                  <ProtectedRoute>
                    <BookingDetailPage />
                  </ProtectedRoute>
                }
              />
              <Route path="*" element={<NotFoundPage />} />
            </Route>

            <Route
              path="/admin"
              element={
                <ProtectedRoute
                  requiredRole="Admin"
                  unauthorizedRedirectTo="/"
                  unauthorizedNotice="Bạn không có quyền truy cập khu vực quản trị."
                >
                  <AdminLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<Navigate to="/admin/movies" replace />} />
              <Route path="movies" element={<AdminMoviesPage />} />
              <Route path="showtimes" element={<AdminShowtimesPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
