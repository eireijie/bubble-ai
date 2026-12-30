/** 0–4: how strong a new password is (8+ characters, then mixed case, a digit, a symbol or 14+ characters). */
export function passwordStrength(pw: string): number {
  if (pw.length < 8) return pw ? 1 : 0;
  let n = 1;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) n++;
  if (/\d/.test(pw)) n++;
  if (/[^A-Za-z0-9]/.test(pw) || pw.length >= 14) n++;
  return Math.min(4, n);
}

/** Four bars that fill as a new password gets stronger; the only words are "Too short". */
export function Meter({ strength, short }: { strength: number; short: boolean }) {
  return (
    <span className="flex items-center gap-2.5 px-1.5" aria-live="polite">
      <span className="ob-meter flex-1 !mt-0" aria-hidden>
        {[1, 2, 3, 4].map((i) => (
          <i key={i} data-on={strength >= i} />
        ))}
      </span>
      {short && <span className="text-[12px] text-muted">Too short</span>}
    </span>
  );
}
