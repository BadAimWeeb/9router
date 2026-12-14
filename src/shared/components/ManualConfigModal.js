"use client";

import Modal from "./Modal";
import Button from "./Button";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";

export default function ManualConfigModal({ isOpen, onClose, title = "Manual Configuration", configs = [], children, copyScope = "manualconfig" }) {
  const { copy, copied } = useCopyToClipboard();

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={title} size="xl">
      <div className="flex flex-col gap-4">
        {children}
        {configs.map((config, index) => (
          <div key={index} className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 break-all text-sm font-medium text-text-main">{config.filename}</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => copy(config.content, `${copyScope}-${index}`)}
              >
                <span className="material-symbols-outlined text-[14px] mr-1">
                  {copied === `${copyScope}-${index}` ? "check" : "content_copy"}
                </span>
                {copied === `${copyScope}-${index}` ? "Copied!" : "Copy"}
              </Button>
            </div>
            <pre className="px-3 py-2 bg-black/5 dark:bg-white/5 rounded font-mono text-xs overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] max-h-72 border border-border">
              {config.preview ?? config.content}
            </pre>
          </div>
        ))}
      </div>
    </Modal>
  );
}
