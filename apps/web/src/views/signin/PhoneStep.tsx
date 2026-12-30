import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { api } from "../../api.ts";
import { PhoneSignIn } from "./parts.tsx";
import { startPhoneSignIn, timeLeft, type PhoneState } from "./logic.ts";

/** "Use my phone" wired up: a code, waiting for the answer, and new codes as they run out. With onReset it's for a forgotten password. */
export function PhoneStep({ onSignedIn, onBack, backTo, onReset, onOther }: { onSignedIn: (token: string) => void; onBack: () => void; backTo?: string; onReset?: (code: string) => void; onOther?: () => void }) {
  const [state, setState] = useState<PhoneState>({ step: "starting" });
  const [qr, setQr] = useState<{ url: string; data: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => startPhoneSignIn({ api, show: setState, signedIn: onSignedIn, onReset }), [attempt]);
  const url = state.step === "code" ? state.url : null;
  useEffect(() => {
    if (!url) return;
    let gone = false;
    void QRCode.toDataURL(url, { margin: 1, width: 480, errorCorrectionLevel: "M", color: { dark: "#0d0d0d", light: "#ffffff" } }).then((data) => !gone && setQr({ url, data }));
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => {
      gone = true;
      clearInterval(t);
    };
  }, [url]);
  return <PhoneSignIn state={state} qr={qr && qr.url === url ? qr.data : null} left={state.step === "code" ? timeLeft(state.expiresAt) : ""} onAgain={() => setAttempt((n) => n + 1)} onBack={onBack} backTo={backTo} onOther={onOther} />;
}
