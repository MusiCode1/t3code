import type { Notification, NotificationBehavior } from "expo-notifications";

import { extractAgentNotificationDeepLink } from "./notificationPayload";

const SHOW: NotificationBehavior = {
  shouldShowBanner: true,
  shouldShowList: true,
  shouldPlaySound: true,
  shouldSetBadge: false,
};

const SUPPRESS: NotificationBehavior = {
  shouldShowBanner: false,
  shouldShowList: false,
  shouldPlaySound: false,
  shouldSetBadge: false,
};

export function foregroundNotificationBehavior(
  notification: Notification,
  deepLinkOnScreen: string | null,
  inAppNotifications = true,
): NotificationBehavior {
  if (notification.request.content.data?.localCompletion === true) return SUPPRESS;
  const target = extractAgentNotificationDeepLink({ notification });
  if (target !== null && (!inAppNotifications || target === deepLinkOnScreen)) {
    return SUPPRESS;
  }
  return SHOW;
}
