import { ComponentType, ReactNode } from 'react';

export function logCrash(
  windowName: string,
  source: string,
  error: unknown,
  componentStack?: string | null,
): void;

export const WidgetCrashFallback: ComponentType;
export const MainCrashFallback: ComponentType;

declare const ErrorBoundary: ComponentType<{
  windowName: string;
  fallback: ReactNode;
  children?: ReactNode;
}>;
export default ErrorBoundary;
