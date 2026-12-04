"use client";

import { useEffect, useRef, useState } from "react";
import { ImagePlus, Trash2 } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import {
  BRANDING_LIMITS,
  LOGO_MIME_TYPES,
  accentCssVars,
  normalizeHexColor,
  type LogoVariant,
  type OrgBranding,
} from "@/lib/brandingShared";

const inputBase =
  "rounded-xl border border-[var(--border-1)] bg-[var(--surface-1)] px-3 py-2 text-sm text-[var(--text-1)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--border-3)]";
const inputClass = `w-full ${inputBase}`;
const secondaryButton =
  "inline-flex items-center gap-2 rounded-xl border border-[var(--border-1)] bg-[var(--surface-1)] px-3 py-2 text-sm font-semibold text-[var(--text-1)] hover:bg-[var(--surface-2)] disabled:opacity-60";
const primaryButton =
  "rounded-xl bg-[var(--accent-solid)] px-3 py-2 text-sm font-semibold text-[var(--accent-solid-fg)] hover:bg-[var(--accent-solid-hover)] disabled:opacity-50";

async function readJson(res: Response) {
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.ok) throw new Error(json?.error || `Request failed (${res.status})`);
  return json as { ok: true; branding: OrgBranding };
}

function LogoSlot({
  variant,
  url,
  busy,
  onPick,
  onRemove,
}: {
  variant: LogoVariant;
  url: string | null;
  busy: boolean;
  onPick: (variant: LogoVariant, file: File) => void;
  onRemove: (variant: LogoVariant) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const isDark = variant === "dark";

  return (
    <div>
      <div className="text-sm font-semibold text-[var(--text-1)]">{isDark ? "Dark mode logo" : "Light mode logo"}</div>
      <div className="mt-0.5 text-xs text-[var(--text-muted)]">
        {isDark ? "Shown when a client views pages in dark mode." : "Shown when a client views pages in light mode."}
      </div>

      <div
        className={[
          "mt-2 grid h-24 place-items-center rounded-xl border p-3",
          isDark ? "border-[#2a2a2a] bg-[#111111]" : "border-[#e5e5e5] bg-white",
        ].join(" ")}
      >
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={`${variant} logo`} className="max-h-16 max-w-full object-contain" />
        ) : (
          <span className={isDark ? "text-xs text-white/50" : "text-xs text-black/40"}>No logo</span>
        )}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept={LOGO_MIME_TYPES.join(",")}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onPick(variant, file);
        }}
      />

      <div className="mt-2 flex items-center gap-2">
        <button type="button" disabled={busy} onClick={() => inputRef.current?.click()} className={secondaryButton}>
          <ImagePlus className="h-4 w-4" />
          {busy ? "Uploading…" : url ? "Replace logo" : "Upload logo"}
        </button>
        {url ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => onRemove(variant)}
            className="inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-[var(--text-2)] hover:bg-[var(--surface-1)] disabled:opacity-60"
          >
            <Trash2 className="h-4 w-4" />
            Remove
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Settings > Branding: how this agency's client-facing share pages look
 * (applied by the share layouts -- see lib/branding.ts). Admin-only.
 */
export default function BrandingSettings() {
  const { toast } = useToast();
  const [branding, setBranding] = useState<OrgBranding | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [studioName, setStudioName] = useState("");
  const [accent, setAccent] = useState("");
  const [welcome, setWelcome] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [uploading, setUploading] = useState<LogoVariant | null>(null);

  function apply(next: OrgBranding) {
    setBranding(next);
    setStudioName(next.studioName ?? "");
    setAccent(next.accentColor ?? "");
    setWelcome(next.welcomeMessage ?? "");
  }

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/owner/settings/branding", { cache: "no-store" });
        if (res.status === 403) {
          setLoadError("Only admins can change client page branding.");
          return;
        }
        apply((await readJson(res)).branding);
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : "Failed to load branding");
      }
    })();
  }, []);

  async function save(field: string, body: Record<string, unknown>, successMessage: string) {
    setSaving(field);
    try {
      const res = await fetch("/api/owner/settings/branding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      apply((await readJson(res)).branding);
      toast({ kind: "success", message: successMessage });
    } catch (e) {
      toast({ kind: "error", message: e instanceof Error ? e.message : "Save failed" });
    } finally {
      setSaving(null);
    }
  }

  async function uploadLogo(variant: LogoVariant, file: File) {
    if (!(LOGO_MIME_TYPES as readonly string[]).includes(file.type)) {
      toast({ kind: "error", message: "Use a PNG, JPG, WebP or SVG image." });
      return;
    }
    if (file.size > BRANDING_LIMITS.logoBytes) {
      toast({ kind: "error", message: "Logo must be 2 MB or smaller." });
      return;
    }

    setUploading(variant);
    try {
      const initRes = await fetch("/api/owner/settings/branding/logo/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ variant, contentType: file.type, size: file.size }),
      });
      const init = await initRes.json().catch(() => null);
      if (!initRes.ok || !init?.ok) throw new Error(init?.error || "Couldn't start the upload");

      const put = await fetch(init.uploadUrl, { method: "PUT", headers: init.headers ?? {}, body: file });
      if (!put.ok) throw new Error(`Upload failed (${put.status})`);

      const res = await fetch("/api/owner/settings/branding/logo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ variant, key: init.key }),
      });
      apply((await readJson(res)).branding);
      toast({ kind: "success", message: "Logo updated" });
    } catch (e) {
      toast({ kind: "error", message: e instanceof Error ? e.message : "Upload failed" });
    } finally {
      setUploading(null);
    }
  }

  async function removeLogo(variant: LogoVariant) {
    setUploading(variant);
    try {
      const res = await fetch(`/api/owner/settings/branding/logo?variant=${variant}`, { method: "DELETE" });
      apply((await readJson(res)).branding);
      toast({ kind: "success", message: "Logo removed" });
    } catch (e) {
      toast({ kind: "error", message: e instanceof Error ? e.message : "Couldn't remove logo" });
    } finally {
      setUploading(null);
    }
  }

  const accentHex = normalizeHexColor(accent);
  const accentPreview = accentHex ? accentCssVars(accentHex) : null;

  return (
    <div className="mt-6 rounded-2xl border border-[var(--border-1)] bg-[var(--surface-0)]/40 p-4">
      <div className="text-sm font-semibold text-[var(--text-1)]">Client page branding</div>
      <div className="mt-1 text-xs text-[var(--text-muted)]">
        How the pages your clients see look when you share a gallery or video.
      </div>

      {loadError ? (
        <div className="mt-4 text-sm text-[var(--text-3)]">{loadError}</div>
      ) : !branding ? (
        <div className="mt-4 text-sm text-[var(--text-muted)]">Loading…</div>
      ) : (
        <div className="mt-5 space-y-6">
          {/* Studio name */}
          <div>
            <div className="text-sm font-semibold text-[var(--text-1)]">Studio name</div>
            <div className="mt-0.5 text-xs text-[var(--text-muted)]">Shown in the browser tab on client pages.</div>
            <div className="mt-2 flex gap-2">
              <input
                value={studioName}
                onChange={(e) => setStudioName(e.target.value)}
                maxLength={BRANDING_LIMITS.studioName}
                placeholder="e.g. Renowned Media"
                className={inputClass}
              />
              <button
                type="button"
                disabled={saving !== null || studioName.trim() === (branding.studioName ?? "")}
                onClick={() => save("studioName", { studioName }, "Studio name saved")}
                className={primaryButton}
              >
                Save
              </button>
            </div>
          </div>

          {/* Logos */}
          <div>
            <div className="grid gap-4 sm:grid-cols-2">
              <LogoSlot
                variant="light"
                url={branding.logoLightUrl}
                busy={uploading === "light"}
                onPick={uploadLogo}
                onRemove={removeLogo}
              />
              <LogoSlot
                variant="dark"
                url={branding.logoDarkUrl}
                busy={uploading === "dark"}
                onPick={uploadLogo}
                onRemove={removeLogo}
              />
            </div>
            <ul className="mt-3 list-disc space-y-0.5 pl-5 text-xs text-[var(--text-muted)]">
              <li>PNG, JPG, WebP or SVG, up to 2 MB</li>
              <li>At least 80 px tall so it stays sharp; wide wordmarks work well</li>
              <li>A transparent background looks best</li>
              <li>Only one logo? It&apos;s shown on a contrasting badge in the other mode</li>
            </ul>
          </div>

          {/* Accent color */}
          <div>
            <div className="text-sm font-semibold text-[var(--text-1)]">Accent color</div>
            <div className="mt-0.5 text-xs text-[var(--text-muted)]">
              Used for buttons and highlights on client pages. Leave empty for the FilmNotes default.
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                type="color"
                value={accentHex ?? "#f59e0b"}
                onChange={(e) => setAccent(e.target.value)}
                aria-label="Pick accent color"
                className="h-10 w-12 cursor-pointer rounded-lg border border-[var(--border-1)] bg-transparent p-1"
              />
              <input
                value={accent}
                onChange={(e) => setAccent(e.target.value)}
                placeholder="#F59E0B"
                aria-label="Accent color hex"
                className={`${inputBase} w-32 font-mono`}
              />
              {accentPreview ? (
                <span
                  className="rounded-xl px-3 py-2 text-sm font-semibold"
                  style={{ background: accentPreview.solid, color: accentPreview.fg }}
                >
                  Preview
                </span>
              ) : null}
              <button
                type="button"
                disabled={
                  saving !== null ||
                  (accent.trim() !== "" && !accentHex) ||
                  (accentHex ?? null) === (branding.accentColor ?? null)
                }
                onClick={() => save("accentColor", { accentColor: accentHex ?? "" }, "Accent color saved")}
                className={primaryButton}
              >
                Save
              </button>
              {branding.accentColor ? (
                <button
                  type="button"
                  disabled={saving !== null}
                  onClick={() => save("accentColor", { accentColor: "" }, "Accent color reset")}
                  className={secondaryButton}
                >
                  Reset
                </button>
              ) : null}
            </div>
            {accent.trim() !== "" && !accentHex ? (
              <div className="mt-1 text-xs text-[var(--danger)]">Use a hex color like #F59E0B.</div>
            ) : null}
          </div>

          {/* Welcome message */}
          <div>
            <div className="text-sm font-semibold text-[var(--text-1)]">Welcome message</div>
            <div className="mt-0.5 text-xs text-[var(--text-muted)]">
              Shown at the top of a shared gallery, e.g. how to leave feedback.
            </div>
            <textarea
              value={welcome}
              onChange={(e) => setWelcome(e.target.value)}
              maxLength={BRANDING_LIMITS.welcomeMessage}
              rows={3}
              placeholder="Thanks for choosing us! Click any video, pause where you'd like a change, and leave a comment."
              className={`${inputClass} mt-2 resize-y`}
            />
            <div className="mt-1 flex items-center justify-between">
              <div className="text-xs text-[var(--text-muted)]">
                {welcome.length}/{BRANDING_LIMITS.welcomeMessage}
              </div>
              <button
                type="button"
                disabled={saving !== null || welcome.trim() === (branding.welcomeMessage ?? "")}
                onClick={() => save("welcomeMessage", { welcomeMessage: welcome }, "Welcome message saved")}
                className={primaryButton}
              >
                Save
              </button>
            </div>
          </div>

          {/* Hide FilmNotes branding */}
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={branding.hideFilmNotes}
              disabled={saving !== null}
              onChange={(e) =>
                save(
                  "hideFilmNotes",
                  { hideFilmNotes: e.target.checked },
                  e.target.checked ? "FilmNotes branding hidden" : "FilmNotes branding shown"
                )
              }
              className="mt-0.5 h-4 w-4 accent-[var(--accent-solid)]"
            />
            <span>
              <span className="block text-sm font-semibold text-[var(--text-1)]">Hide FilmNotes branding</span>
              <span className="mt-0.5 block text-xs text-[var(--text-muted)]">
                Removes the FilmNotes name, logo and tab icon from client pages.
              </span>
            </span>
          </label>
        </div>
      )}
    </div>
  );
}
