const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
const BROADCAST_FALLBACK_RETRY_SECONDS = 2;
const BROADCAST_MAX_RETRY_AFTER_SECONDS = 60;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getBroadcastProfile = (targetCount) => {
  if (targetCount <= 200) {
    return {
      perMessageDelayMs: 60,
      maxRetries: 2,
    };
  }

  if (targetCount <= 1000) {
    return {
      perMessageDelayMs: 90,
      maxRetries: 3,
    };
  }

  return {
    perMessageDelayMs: 130,
    maxRetries: 4,
  };
};

const extractRetryAfterSeconds = (error) => {
  const fromParameters = Number(error?.parameters?.retry_after);
  if (Number.isFinite(fromParameters) && fromParameters > 0) {
    return fromParameters;
  }

  const fromResponse = Number(error?.response?.parameters?.retry_after);
  if (Number.isFinite(fromResponse) && fromResponse > 0) {
    return fromResponse;
  }

  const text = String(error?.description || error?.message || "");
  const match = text.match(/retry after\s*(\d+)/i);
  if (!match) return null;

  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const normalizeUserIds = (userIds) =>
  Array.from(
    new Set(
      (userIds || [])
        .map((id) => String(id || "").trim())
        .filter((id) => /^\d+$/.test(id)),
    ),
  );

const validateNotificationMessage = (
  message,
  { minLength = 2, maxLength = TELEGRAM_MAX_MESSAGE_LENGTH } = {},
) => {
  const normalized = String(message || "").trim();

  if (normalized.length < minLength) {
    return {
      ok: false,
      code: "TOO_SHORT",
      length: normalized.length,
      minLength,
      maxLength,
    };
  }

  if (normalized.length > maxLength) {
    return {
      ok: false,
      code: "TOO_LONG",
      length: normalized.length,
      minLength,
      maxLength,
    };
  }

  return {
    ok: true,
    message: normalized,
    length: normalized.length,
    minLength,
    maxLength,
  };
};

const sendBroadcastMessages = async ({
  telegram,
  userIds,
  message,
  onStart,
}) => {
  const uniqueUserIds = normalizeUserIds(userIds);
  const profile = getBroadcastProfile(uniqueUserIds.length);

  if (!uniqueUserIds.length) {
    return {
      targetCount: 0,
      sent: 0,
      failed: 0,
      blocked: 0,
      rateLimitedFailures: 0,
      retriedSuccesses: 0,
      profile,
    };
  }

  if (typeof onStart === "function") {
    await onStart({
      targetCount: uniqueUserIds.length,
      profile,
    });
  }

  const sendWithRetry = async (userId) => {
    let retryCount = 0;

    while (retryCount <= profile.maxRetries) {
      try {
        await telegram.sendMessage(userId, message);
        return { ok: true, usedRetry: retryCount > 0 };
      } catch (error) {
        const errorText = String(error?.description || error?.message || "");
        const retryAfterSeconds = extractRetryAfterSeconds(error);
        const isRateLimited =
          Boolean(retryAfterSeconds) ||
          /too many requests|\b429\b/i.test(errorText);

        if (isRateLimited && retryCount < profile.maxRetries) {
          const fallbackSeconds =
            BROADCAST_FALLBACK_RETRY_SECONDS * (retryCount + 1);
          const waitSeconds = Math.min(
            retryAfterSeconds || fallbackSeconds,
            BROADCAST_MAX_RETRY_AFTER_SECONDS,
          );
          retryCount += 1;
          await sleep(waitSeconds * 1000);
          continue;
        }

        return {
          ok: false,
          isBlocked:
            /blocked by the user|chat not found|user is deactivated/i.test(
              errorText,
            ),
          isRateLimited,
        };
      }
    }

    return { ok: false, isBlocked: false, isRateLimited: false };
  };

  let sent = 0;
  let failed = 0;
  let blocked = 0;
  let rateLimitedFailures = 0;
  let retriedSuccesses = 0;

  for (let i = 0; i < uniqueUserIds.length; i += 1) {
    const userId = uniqueUserIds[i];
    const result = await sendWithRetry(userId);

    if (result.ok) {
      sent += 1;
      if (result.usedRetry) retriedSuccesses += 1;
    } else {
      failed += 1;
      if (result.isBlocked) blocked += 1;
      if (result.isRateLimited) rateLimitedFailures += 1;
    }

    if (i + 1 < uniqueUserIds.length) {
      await sleep(profile.perMessageDelayMs);
    }
  }

  return {
    targetCount: uniqueUserIds.length,
    sent,
    failed,
    blocked,
    rateLimitedFailures,
    retriedSuccesses,
    profile,
  };
};

module.exports = {
  TELEGRAM_MAX_MESSAGE_LENGTH,
  validateNotificationMessage,
  sendBroadcastMessages,
};
