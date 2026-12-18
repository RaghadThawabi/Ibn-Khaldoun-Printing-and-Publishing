import { useEffect, useState } from "react";
import {
  getGetPushConfigQueryKey,
  useCheckPushSubscription,
  useCreatePushSubscription,
  useDeletePushSubscription,
  useGetPushConfig,
} from "@workspace/api-client-react";
import {
  decodeVapidPublicKey,
  getBrowserPushSupport,
  registerBrowserPushWorker,
} from "@/lib/browser-push";

export function BrowserPushControl() {
  const config = useGetPushConfig({
    query: { queryKey: getGetPushConfigQueryKey() },
  });
  const checkSubscription = useCheckPushSubscription();
  const saveSubscription = useCreatePushSubscription();
  const removeSubscription = useDeletePushSubscription();
  const [supported] = useState(() => getBrowserPushSupport().supported);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(
    () =>
      typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );
  const [subscriptionId, setSubscriptionId] = useState<number | null>(null);
  const [checking, setChecking] = useState(true);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function refreshDeviceStatus() {
      if (!supported || typeof Notification === "undefined") {
        setChecking(false);
        return;
      }
      setPermission(Notification.permission);
      try {
        const registration = await navigator.serviceWorker.getRegistration();
        const subscription = await registration?.pushManager.getSubscription();
        if (!subscription) {
          if (!cancelled) setSubscriptionId(null);
          return;
        }
        const result = await checkSubscription.mutateAsync({
          data: { endpoint: subscription.endpoint },
        });
        if (result.expired) {
          await subscription.unsubscribe();
          if (!cancelled) {
            setSubscriptionId(null);
            setMessage("انتهت صلاحية الاشتراك السابق. يمكنك تفعيل هذا الجهاز مجدداً.");
          }
          return;
        }
        if (!cancelled) {
          setSubscriptionId(result.subscribed ? result.subscriptionId : null);
        }
      } catch {
        if (!cancelled) setMessage("تعذّر التحقق من حالة هذا الجهاز.");
      } finally {
        if (!cancelled) setChecking(false);
      }
    }
    void refreshDeviceStatus();
    return () => {
      cancelled = true;
    };
  }, [supported]);

  const enable = async () => {
    setWorking(true);
    setMessage("");
    try {
      if (!supported) {
        setMessage("هذا المتصفح أو الاتصال الحالي لا يدعم إشعارات المتصفح.");
        return;
      }
      if (!config.data?.enabled || !config.data.vapidPublicKey) {
        setMessage("إشعارات المتصفح غير مهيأة حالياً في هذه البيئة.");
        return;
      }
      const requestedPermission = await Notification.requestPermission();
      setPermission(requestedPermission);
      if (requestedPermission !== "granted") {
        setMessage(
          requestedPermission === "denied"
            ? "تم حظر الإشعارات. فعّلها من إعدادات المتصفح."
            : "لم يتم منح إذن الإشعارات.",
        );
        return;
      }
      const registration = await registerBrowserPushWorker();
      const existing = await registration.pushManager.getSubscription();
      const subscription =
        existing ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeVapidPublicKey(config.data.vapidPublicKey),
        }));
      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
        throw new Error("The browser returned an incomplete subscription.");
      }
      const saved = await saveSubscription.mutateAsync({
        data: {
          endpoint: json.endpoint,
          keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        },
      });
      setSubscriptionId(saved.id);
      setMessage("تم تفعيل الإشعارات لهذا الجهاز.");
    } catch {
      setMessage("تعذّر تفعيل إشعارات المتصفح. حاول مرة أخرى.");
    } finally {
      setWorking(false);
    }
  };

  const disable = async () => {
    setWorking(true);
    setMessage("");
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      const currentId =
        subscription && subscriptionId === null
          ? (
              await checkSubscription.mutateAsync({
                data: { endpoint: subscription.endpoint },
              })
            ).subscriptionId
          : subscriptionId;
      if (currentId !== null) {
        await removeSubscription.mutateAsync({ subscriptionId: currentId });
      }
      await subscription?.unsubscribe();
      setSubscriptionId(null);
      setMessage("تم إيقاف الإشعارات لهذا الجهاز.");
    } catch {
      setMessage("تعذّر إيقاف الإشعارات. لم يتم تغيير حالة الحساب.");
    } finally {
      setWorking(false);
    }
  };

  const statusText =
    permission === "unsupported"
      ? "هذا المتصفح لا يدعم إشعارات المتصفح."
      : !supported
        ? "تتطلب إشعارات المتصفح اتصالاً آمناً ومتصفحاً داعماً."
        : permission === "denied"
          ? "الإذن محظور. غيّر إعدادات الإشعارات في المتصفح."
          : config.data?.enabled === false
            ? "خدمة الإشعارات غير مهيأة في هذه البيئة."
            : checking
              ? "جارٍ التحقق من هذا الجهاز..."
              : subscriptionId !== null
                ? "الإشعارات مفعّلة لهذا الجهاز."
                : "الإشعارات غير مفعّلة لهذا الجهاز.";

  return (
    <section className="browser-push-control" aria-label="إعدادات إشعارات المتصفح">
      <div className="browser-push-copy">
        <strong>إشعارات المتصفح</strong>
        <span data-testid="status-browser-push">{statusText}</span>
      </div>
      {supported && (
        subscriptionId !== null ? (
          <button
            className="btn btn-quiet"
            type="button"
            onClick={() => void disable()}
            disabled={working}
            data-testid="button-disable-browser-push"
          >
            {working ? "جارٍ الإيقاف..." : "إيقاف لهذا الجهاز"}
          </button>
        ) : config.data?.enabled && permission !== "denied" ? (
          <button
            className="btn btn-outline"
            type="button"
            onClick={() => void enable()}
            disabled={working || checking || config.isLoading}
            data-testid="button-enable-browser-push"
          >
            {working ? "جارٍ التفعيل..." : "تفعيل لهذا الجهاز"}
          </button>
        ) : null
      )}
      {message && (
        <span className="browser-push-message" role="status" data-testid="text-browser-push-message">
          {message}
        </span>
      )}
    </section>
  );
}
