import React, { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Check, Mic, RotateCcw, Sparkles, Users, X } from "lucide-react";
import {
  DEFAULT_HOST_DUO,
  HOST_DUO_PRESETS,
  HOST_VOICE_OPTIONS,
  sanitizeHostDuo,
} from "../lib/hosts";
import { vinylSfx } from "../lib/sfx";
import type { HostDuo, HostVoiceName } from "../types";

interface HostSelectorModalProps {
  open: boolean;
  hosts: HostDuo;
  onClose: () => void;
  onApply: (nextHosts: HostDuo) => void;
}

export default function HostSelectorModal({
  open,
  hosts,
  onClose,
  onApply,
}: HostSelectorModalProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [draft, setDraft] = useState<HostDuo>(hosts);

  useEffect(() => {
    if (open) {
      setDraft([
        { ...hosts[0] },
        { ...hosts[1] },
      ]);
    }
  }, [open, hosts]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const updateHostField = (
    slot: 0 | 1,
    field: "name" | "persona" | "voice",
    value: string,
  ) => {
    setDraft((prev) => {
      const next: HostDuo = [{ ...prev[0] }, { ...prev[1] }];
      if (field === "voice") {
        next[slot].voice = value as HostVoiceName;
      } else {
        next[slot][field] = value;
      }
      return next;
    });
  };

  const handleSelectPreset = (presetHosts: HostDuo) => {
    vinylSfx.playSoftSwitch();
    setDraft([{ ...presetHosts[0] }, { ...presetHosts[1] }]);
  };

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    onApply(sanitizeHostDuo(draft));
  };

  const handleResetDefault = () => {
    vinylSfx.playSoftSwitch();
    setDraft([{ ...DEFAULT_HOST_DUO[0] }, { ...DEFAULT_HOST_DUO[1] }]);
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="host-selector-backdrop"
          initial={prefersReducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={prefersReducedMotion ? undefined : { opacity: 0 }}
          transition={{ duration: 0.2 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/45 backdrop-blur-md overflow-y-auto"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="host-modal-title"
            initial={
              prefersReducedMotion
                ? false
                : { opacity: 0, scale: 0.97, y: 10 }
            }
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={
              prefersReducedMotion
                ? undefined
                : { opacity: 0, scale: 0.97, y: 8 }
            }
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl liquid-glass-surface rounded-3xl p-5 sm:p-7 text-[var(--ps-ink)] my-auto max-h-[90vh] overflow-y-auto studio-scroll"
          >
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-white/30">
              <div>
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--ps-muted)] mb-1">
                  <Users className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Studio Booth Casting</span>
                </div>
                <h2
                  id="host-modal-title"
                  className="font-display text-xl sm:text-2xl font-bold tracking-tight text-[var(--ps-ink)]"
                >
                  Choose your radio commenters
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-[var(--ps-muted)]">
                  Pick a co-host duo or invent your own personalities, names, and studio voices.
                </p>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close commenter settings"
                className="p-2 rounded-xl liquid-glass-control text-[var(--ps-muted)] hover:text-[var(--ps-ink)] shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSave} className="mt-5 space-y-6">
              {/* Quick Presets */}
              <div>
                <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-[var(--ps-muted)] mb-2.5">
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Quick Duo Presets</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {HOST_DUO_PRESETS.map((preset) => {
                    const isSelected =
                      draft[0].name.trim().toLowerCase() ===
                        preset.hosts[0].name.toLowerCase() &&
                      draft[1].name.trim().toLowerCase() ===
                        preset.hosts[1].name.toLowerCase() &&
                      draft[0].voice === preset.hosts[0].voice &&
                      draft[1].voice === preset.hosts[1].voice;

                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleSelectPreset(preset.hosts)}
                        className={
                          isSelected
                            ? "text-left p-3.5 rounded-2xl border border-[var(--ps-accent-border)] bg-[var(--ps-accent)]/35 backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.4)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                            : "text-left p-3.5 rounded-2xl liquid-glass-subtle hover:border-white/75 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                        }
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-[var(--ps-ink)]">
                            {preset.title}
                          </span>
                          {isSelected && (
                            <Check
                              className="w-4 h-4 text-[var(--ps-ink)] shrink-0"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                        <p className="text-xs text-[var(--ps-muted)] mt-0.5">
                          {preset.tagline}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Custom Co-Hosts Editor */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {([0, 1] as const).map((slot) => {
                  const host = draft[slot];
                  const isFirst = slot === 0;
                  const inputPrefix = `host-${slot}`;
                  return (
                    <div
                      key={slot}
                      className="rounded-2xl liquid-glass-subtle p-4 space-y-3"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={
                            isFirst
                              ? "w-2.5 h-2.5 rounded-full bg-[#F5A86E]"
                              : "w-2.5 h-2.5 rounded-full bg-[#68D3B4]"
                          }
                        />
                        <Mic
                          className="w-3.5 h-3.5 text-[var(--ps-muted)]"
                          aria-hidden="true"
                        />
                        <span className="text-xs font-semibold text-[var(--ps-ink)]">
                          {isFirst ? "Commenter 1" : "Commenter 2"}
                        </span>
                      </div>

                      <div>
                        <label
                          htmlFor={`${inputPrefix}-name`}
                          className="block text-xs font-medium text-[var(--ps-muted)] mb-1"
                        >
                          Name
                        </label>
                        <input
                          id={`${inputPrefix}-name`}
                          type="text"
                          maxLength={24}
                          value={host.name}
                          onChange={(e) =>
                            updateHostField(slot, "name", e.target.value)
                          }
                          placeholder={isFirst ? "Alex" : "Sam"}
                          className="w-full rounded-xl liquid-glass-control px-3 py-2 text-sm text-[var(--ps-ink)] placeholder:text-[var(--ps-muted)]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`${inputPrefix}-voice`}
                          className="block text-xs font-medium text-[var(--ps-muted)] mb-1"
                        >
                          Studio Voice
                        </label>
                        <select
                          id={`${inputPrefix}-voice`}
                          value={host.voice}
                          onChange={(e) =>
                            updateHostField(slot, "voice", e.target.value)
                          }
                          className="w-full rounded-xl liquid-glass-control px-3 py-2 text-sm text-[var(--ps-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                        >
                          {HOST_VOICE_OPTIONS.map((opt) => (
                            <option
                              key={opt.value}
                              value={opt.value}
                              className="bg-[#1B142B] text-white"
                            >
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor={`${inputPrefix}-persona`}
                          className="block text-xs font-medium text-[var(--ps-muted)] mb-1"
                        >
                          Personality & Vibe
                        </label>
                        <textarea
                          id={`${inputPrefix}-persona`}
                          rows={3}
                          maxLength={160}
                          value={host.persona}
                          onChange={(e) =>
                            updateHostField(slot, "persona", e.target.value)
                          }
                          placeholder="Describe how this host talks, reacts, and what music details they notice..."
                          className="w-full rounded-xl liquid-glass-control px-3 py-2 text-xs leading-relaxed text-[var(--ps-ink)] placeholder:text-[var(--ps-muted)]/60 resize-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="pt-3 border-t border-white/25 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={handleResetDefault}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl liquid-glass-control text-xs sm:text-sm font-medium text-[var(--ps-muted)] hover:text-[var(--ps-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Reset to Alex &amp; Sam</span>
                </button>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 rounded-xl liquid-glass-control text-xs sm:text-sm font-medium text-[var(--ps-muted)] hover:text-[var(--ps-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[var(--ps-accent)] hover:bg-[var(--ps-accent-hover)] text-[var(--ps-accent-ink)] border border-[var(--ps-accent-border)] text-xs sm:text-sm font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.55),0_8px_20px_-6px_var(--ps-shadow)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                  >
                    <Check className="w-4 h-4" aria-hidden="true" />
                    <span>Apply commenters</span>
                  </button>
                </div>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
