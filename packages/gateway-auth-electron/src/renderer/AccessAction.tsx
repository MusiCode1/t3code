import { secureOrigin } from "@t3tools/gateway-auth-core/core";
import { GTProvider, T, useGT } from "gt-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import en from "./translations/en.json" with { type: "json" };
import he from "./translations/he.json" with { type: "json" };

type Attempt = { readonly id: string; readonly code: string };
type AccessStatus = "missing" | "active" | "expired" | "unavailable" | null;

interface AccessBridge {
  begin(url: string): Promise<Attempt | null>;
  finish(id: string, paired: boolean): Promise<boolean | null>;
  status(url: string): Promise<AccessStatus>;
}

interface ButtonProps {
  readonly children: ReactNode;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}

interface AccessActionProps {
  readonly access: AccessBridge | undefined;
  readonly locale: string;
  readonly url: string;
  readonly disabled?: boolean;
  readonly reconnect?: boolean;
  readonly connected?: boolean;
  readonly authenticationFailed?: boolean;
  readonly renderButton: (props: ButtonProps) => ReactNode;
  readonly onConnect: (attemptId: string) => Promise<boolean>;
}

function accessOrigin(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return secureOrigin(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
}

export function GatewayAccessAction({ access, locale, url, ...props }: AccessActionProps) {
  const origin = accessOrigin(url);
  if (access === undefined || origin === null) return null;
  const language = locale.toLowerCase().split("-")[0] === "he" ? "he" : "en";
  return (
    <GTProvider
      locale={language}
      translations={language === "he" ? he : en}
      _syncConditions={false}
    >
      <AccessAction key={origin} {...props} access={access} origin={origin} />
    </GTProvider>
  );
}

function AccessAction({
  access,
  origin,
  disabled,
  reconnect,
  connected,
  authenticationFailed,
  renderButton,
  onConnect,
}: Omit<AccessActionProps, "access" | "locale" | "url"> & {
  readonly access: AccessBridge;
  readonly origin: string;
}) {
  const gt = useGT();
  const [status, setStatus] = useState<AccessStatus>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef<Attempt | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const current = pending.current;
      pending.current = null;
      if (current !== null) void access.finish(current.id, false).catch(() => undefined);
    };
  }, [access]);

  useEffect(() => {
    if (!reconnect) return;
    let active = true;
    const refresh = () => {
      void access.status(origin).then(
        (next) => {
          if (active) setStatus(next);
        },
        () => {
          if (active) setStatus(null);
        },
      );
    };
    refresh();
    const timer = setInterval(refresh, 60_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [access, origin, reconnect]);

  async function begin() {
    setFailed(false);
    setBusy(true);
    try {
      const current = await access.begin(origin);
      if (current === null) {
        if (mounted.current) setFailed(true);
        return;
      }
      if (!mounted.current) {
        await access.finish(current.id, false);
        return;
      }
      pending.current = current;
      setAttempt(current);
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function finish(openWindow: boolean) {
    const current = pending.current;
    if (current === null) return;
    setBusy(true);
    try {
      if (openWindow) {
        const connected = await onConnect(current.id);
        if (mounted.current) {
          if (connected) setStatus("active");
          else setFailed(true);
        }
      }
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      await access.finish(current.id, false).catch(() => undefined);
      pending.current = null;
      if (mounted.current) {
        setAttempt(null);
        setBusy(false);
      }
    }
  }

  const canReconnect =
    status === "expired" ||
    (!connected && (status === "active" || (status === "missing" && authenticationFailed)));
  if (reconnect && attempt === null && !canReconnect) {
    return null;
  }

  return (
    <div>
      {reconnect && status === "expired" && attempt === null ? (
        <p>
          <T>Cloudflare Access sign-in has expired.</T>
        </p>
      ) : null}
      {attempt === null ? (
        renderButton({
          children: reconnect
            ? gt`Sign in to Cloudflare Access again`
            : gt`Sign in with Cloudflare Access`,
          disabled: disabled || busy,
          onClick: () => void begin(),
        })
      ) : (
        <>
          <p>
            <T>Compare this code with the code shown in the sign-in window.</T>{" "}
            <code dir="ltr">{attempt.code}</code>
          </p>
          {renderButton({
            children: gt`Open sign-in window`,
            disabled: disabled || busy,
            onClick: () => void finish(true),
          })}
          {renderButton({
            children: gt`Cancel`,
            disabled: busy,
            onClick: () => void finish(false),
          })}
        </>
      )}
      {failed ? (
        <p role="alert">
          <T>Cloudflare Access sign-in did not finish.</T>
        </p>
      ) : null}
    </div>
  );
}
