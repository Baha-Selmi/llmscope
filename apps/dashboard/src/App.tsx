import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Overview } from './pages/Overview';
import { Traces } from './pages/Traces';
import { TraceDetailPage } from './pages/TraceDetail';
import { Compare } from './pages/Compare';
import { SettingsPage } from './pages/Settings';
import { EmptyState } from './components/ui';

export function App() {
  return (
    <BrowserRouter>
      <Layout>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/traces" element={<Traces />} />
          <Route path="/traces/:id" element={<TraceDetailPage />} />
          <Route path="/compare" element={<Compare />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<EmptyState title="Page not found">That route doesn't exist.</EmptyState>} />
        </Routes>
      </Layout>
    </BrowserRouter>
  );
}
