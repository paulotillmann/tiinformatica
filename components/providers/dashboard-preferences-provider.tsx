'use client';

import * as React from 'react';
import { toast } from 'sonner';

interface DashboardPreferencesContextType {
  hideValues: boolean;
  toggleHideValues: () => void;
  setHideValues: (value: boolean) => void;
}

const STORAGE_KEY = 'ti_dashboard_hide_values';

const DashboardPreferencesContext = React.createContext<DashboardPreferencesContextType>({
  hideValues: true,
  toggleHideValues: () => {},
  setHideValues: () => {},
});

export function DashboardPreferencesProvider({ children }: { children: React.ReactNode }) {
  // Requisito: Inicia ativo por padrão (true) ao carregar a página
  const [hideValues, setHideValuesState] = React.useState<boolean>(true);

  React.useEffect(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored !== null) {
        setHideValuesState(stored === 'true');
      } else {
        // Padrão inicial ativo
        setHideValuesState(true);
      }
    } catch {
      setHideValuesState(true);
    }

    const handleStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY && e.newValue !== null) {
        setHideValuesState(e.newValue === 'true');
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const toggleHideValues = React.useCallback(() => {
    setHideValuesState((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_KEY, String(next));
      } catch {
        // ignore
      }
      toast.info(
        next
          ? '🔒 Modo privacidade ativado (valores ocultos)'
          : '👁️ Valores dos indicadores exibidos',
        { duration: 2000 }
      );
      return next;
    });
  }, []);

  const setHideValues = React.useCallback((value: boolean) => {
    setHideValuesState(value);
    try {
      localStorage.setItem(STORAGE_KEY, String(value));
    } catch {
      // ignore
    }
  }, []);

  return (
    <DashboardPreferencesContext.Provider
      value={{
        hideValues,
        toggleHideValues,
        setHideValues,
      }}
    >
      {children}
    </DashboardPreferencesContext.Provider>
  );
}

export function useDashboardPreferences() {
  return React.useContext(DashboardPreferencesContext);
}
