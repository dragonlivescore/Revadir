/**
 * Helper hộp thoại Confirm / Prompt / Alert dùng chung cho các lazy module (Caddie, Admin, Dashboard, Backup).
 * Tách riêng khỏi `helpers.js` để không cộng dung lượng vào initial bundle `core-shell`.
 */

const _fmtDialogMsg = (c) =>
  [c.message, ...(Array.isArray(c.details) ? c.details : [])].filter(Boolean).join("\n");

export const confirmAction = (host, opts) => {
  const c = typeof opts === "string" ? { message: opts } : opts || {};
  return host?.showConfirmDialog
    ? host.showConfirmDialog(c)
    : Promise.resolve(
        typeof window !== "undefined" && typeof window.confirm === "function" ? window.confirm(_fmtDialogMsg(c)) : true
      );
};

export const promptAction = (host, opts) => {
  const c = typeof opts === "string" ? { message: opts } : opts || {};
  return host?.showPromptDialog
    ? host.showPromptDialog(c)
    : Promise.resolve(
        typeof window !== "undefined" && typeof window.prompt === "function"
          ? window.prompt(_fmtDialogMsg(c), c.defaultValue !== undefined ? String(c.defaultValue) : "")
          : null
      );
};

export const alertAction = (host, opts) => {
  const c = typeof opts === "string" ? { message: opts } : opts || {};
  if (host?.showAlertDialog) return host.showAlertDialog(c);
  return host?.showConfirmDialog
    ? host.showConfirmDialog({
        title: "Thông báo",
        confirmText: "Đã hiểu",
        tone: "amber",
        icon: "⚠️",
        ...c,
        cancelText: null
      })
    : Promise.resolve(true);
};
