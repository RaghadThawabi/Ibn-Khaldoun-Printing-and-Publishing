const notificationTitlePrefix = "(●) ";
let faviconRequestVersion = 0;

export function notificationTitleForUnreadState(title: string, hasUnread: boolean): string {
  const baseTitle = title.replace(/^\(●\)\s*/, "");
  return hasUnread ? `${notificationTitlePrefix}${baseTitle}` : baseTitle;
}

export function updateNotificationFavicon(hasUnread: boolean): void {
  if (typeof document === "undefined") return;
  const link = document.getElementById("app-favicon") as HTMLLinkElement | null;
  if (!link) return;

  const originalHref = link.dataset.originalHref || link.href;
  link.dataset.originalHref = originalHref;
  const requestVersion = ++faviconRequestVersion;
  if (!hasUnread) {
    link.href = originalHref;
    return;
  }

  const image = new Image();
  image.onload = () => {
    if (requestVersion !== faviconRequestVersion) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 32;
      canvas.height = 32;
      const context = canvas.getContext("2d");
      if (!context) return;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      context.beginPath();
      context.arc(25, 7, 6, 0, Math.PI * 2);
      context.fillStyle = "#a64434";
      context.fill();
      context.lineWidth = 2;
      context.strokeStyle = "#ffffff";
      context.stroke();
      link.href = canvas.toDataURL("image/png");
    } catch {
      // Keep the existing favicon if the browser cannot create a canvas icon.
    }
  };
  image.src = originalHref;
}
