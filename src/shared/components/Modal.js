"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/shared/utils/cn";
import Button from "./Button";

const openDialogs = [];
let ownsScrollLock = false;

// Shared dialog behavior: Escape, focus trap/restore and scroll lock.
export function useDialogBehavior({ isOpen, onClose, panelRef }) {
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const panel = panelRef.current;
    const previouslyFocused = document.activeElement;
    const dialog = { panel, previouslyFocused };
    if (!openDialogs.length) ownsScrollLock = !document.documentElement.classList.contains("lg-scroll-locked");
    openDialogs.push(dialog);
    document.documentElement.classList.add("lg-scroll-locked");

    const selector = 'a[href], button, textarea, input, select, [tabindex]';
    const getFocusable = () => Array.from(panel?.querySelectorAll(selector) || [])
      .filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length > 0);

    const focusFirst = () => {
      if (openDialogs.at(-1) !== dialog || panel?.inert || panel?.contains(document.activeElement)) return;
      const first = getFocusable()[0];
      if (first) first.focus();
      else panel?.focus();
    };
    const timer = window.setTimeout(focusFirst, 0);

    const handleKeyDown = (event) => {
      if (openDialogs.at(-1) !== dialog || panel?.inert || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== "Tab") return;

      const items = getFocusable();
      if (!items.length) {
        event.preventDefault();
        panel?.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (!panel?.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", handleKeyDown);
      const index = openDialogs.indexOf(dialog);
      const nextDialog = openDialogs[index + 1];
      openDialogs.splice(index, 1);
      if (nextDialog) {
        if (panel?.contains(nextDialog.previouslyFocused)) nextDialog.previouslyFocused = dialog.previouslyFocused;
        return;
      }
      if (!openDialogs.length && ownsScrollLock) document.documentElement.classList.remove("lg-scroll-locked");
      if (dialog.previouslyFocused instanceof HTMLElement && dialog.previouslyFocused.isConnected) {
        dialog.previouslyFocused.focus();
      } else {
        openDialogs.at(-1)?.panel?.focus();
      }
    };
  }, [isOpen, panelRef]);
}

export default function Modal({
  isOpen,
  onClose,
  title,
  children,
  footer,
  size = "md",
  closeOnOverlay = true,
  showTrafficLights = true,
  inert = false,
  className,
}) {
  const panelRef = useRef(null);
  const sizes = {
    sm: "max-w-sm",
    md: "max-w-md",
    lg: "max-w-lg",
    xl: "max-w-xl",
    full: "max-w-4xl",
  };

  useDialogBehavior({ isOpen, onClose, panelRef });

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Overlay */}
      <div
        className="absolute inset-0 lg-scrim fade-in"
        onClick={closeOnOverlay && !inert ? onClose : undefined}
        aria-hidden="true"
      />

      {/* Modal content */}
      <div
        ref={panelRef}
        role="dialog"
        inert={inert}
        aria-modal="true"
        aria-label={title || "Dialog"}
        tabIndex={-1}
        className={cn(
          "relative w-full lg-glass-strong",
          "rounded-[28px]",
          "lg-materialize",
          sizes[size],
          className
        )}
      >
        {/* Header */}
        {(title || showTrafficLights) && (
          <div className="flex min-h-12 items-center justify-between gap-3 border-b border-border p-2 pl-4">
            {title ? (
              <h2 className="min-w-0 truncate text-lg font-semibold text-text-main">{title}</h2>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex size-8 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-black/[0.04] hover:text-text-main dark:hover:bg-white/8"
            >
              <span className="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>
        )}

        {/* Body */}
        <div className="p-6 max-h-[calc(85vh-100px)] overflow-y-auto custom-scrollbar">{children}</div>

        {/* Footer */}
        {footer && (
          <div className="flex items-center justify-end gap-3 p-5 px-6 border-t border-border">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function ConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  title = "Confirm",
  message,
  confirmText = "Confirm",
  cancelText = "Cancel",
  variant = "danger",
  loading = false,
}) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={() => { if (!loading) onClose(); }}
      title={title}
      size="sm"
      footer={
        <>
          {cancelText ? (
            <Button variant="ghost" onClick={onClose} disabled={loading}>
              {cancelText}
            </Button>
          ) : null}
          <Button variant={variant} onClick={onConfirm} loading={loading}>
            {confirmText}
          </Button>
        </>
      }
    >
      <div className="text-text-muted">{message}</div>
    </Modal>
  );
}
