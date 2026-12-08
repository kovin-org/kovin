import type { ClassificationId, SessionVisibility } from "@kovin/core";

export interface SlackChannelMetadata {
  id: string;
  name?: string;
  isIm?: boolean;
  isMpim?: boolean;
  isPrivate?: boolean;
  isExtShared?: boolean;
  isShared?: boolean;
}

export interface SlackUserProfile {
  id: string;
  name?: string;
  realName?: string;
  email?: string;
  isBot?: boolean;
  /** Single-channel or multi-channel guest in Slack Enterprise/Pro */
  isRestricted?: boolean;
  isUltraRestricted?: boolean;
  /** External user from Slack Connect */
  isStranger?: boolean;
}

export interface SlackClassifierConfig {
  /** When non-empty, every non-bot member must have an email in one of these domains to be treated as an employee */
  employeeEmailDomains: string[];
  /** Explicit Slack User IDs treated as partners/contractors regardless of guest flag */
  partnerUserIds: string[];
  employeeClassification: ClassificationId;
  partnerClassification: ClassificationId;
  failClosedToPartner: boolean;
}

export interface SlackClassificationDecision {
  visibility: SessionVisibility;
  classification: ClassificationId;
  reason: string;
}

function getPartnerReasonForUser(
  user: SlackUserProfile,
  config: SlackClassifierConfig,
): string | undefined {
  const label = user.realName || user.name || user.id;

  if (user.isRestricted || user.isUltraRestricted || user.isStranger) {
    return `ゲスト/外部ユーザー (${label})`;
  }

  if (config.partnerUserIds.includes(user.id)) {
    return `パートナー登録ユーザー (${label})`;
  }

  if (config.employeeEmailDomains.length > 0) {
    const allowedDomains = new Set(config.employeeEmailDomains.map((d) => d.toLowerCase().replace(/^@/, "")));
    const email = user.email?.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      return `メールドメイン未確認ユーザー (${label})`;
    }
    const domain = email.split("@").pop() ?? "";
    if (!allowedDomains.has(domain)) {
      return `社外ドメインユーザー (${label}: @${domain})`;
    }
  }

  return undefined;
}

/**
 * Identity-based Slack channel classifier (never relies on mutable channel names).
 *
 * Rules (evaluated in strict fail-closed order):
 * 1. DM (`isIm`) -> `personal` session scoped to sender's own identity clearance
 * 2. Slack Connect (`isExtShared`) -> `team` / `partner`
 * 3. Sender or ANY non-bot channel member is a guest, in `partnerUserIds`, or outside `employeeEmailDomains` -> `team` / `partner`
 * 4. Member lookup failure with `failClosedToPartner` -> `team` / `partner`
 * 5. Otherwise (every member verified as internal employee) -> `team` / `employee`
 */
export function classifySlackContext(input: {
  channel: SlackChannelMetadata;
  sender?: SlackUserProfile;
  members?: SlackUserProfile[];
  memberLookupFailed?: boolean;
  config: SlackClassifierConfig;
}): SlackClassificationDecision {
  const { channel, sender, members, memberLookupFailed, config } = input;

  // 1. Direct Message -> personal session
  if (channel.isIm) {
    const senderPartnerReason = sender ? getPartnerReasonForUser(sender, config) : undefined;
    if (senderPartnerReason) {
      return {
        visibility: "personal",
        classification: config.partnerClassification,
        reason: `DM（${senderPartnerReason}のためパートナー可区分）`,
      };
    }
    return {
      visibility: "personal",
      classification: config.employeeClassification,
      reason: "DM（パーソナルセッション）",
    };
  }

  // 2. Slack Connect / external shared channel
  if (channel.isExtShared) {
    return {
      visibility: "team",
      classification: config.partnerClassification,
      reason: "外部共有チャンネル (Slack Connect) のためパートナー可区分に自動制限",
    };
  }

  // 3. Identity check on sender & every non-bot channel member
  if (sender && !sender.isBot) {
    const senderPartnerReason = getPartnerReasonForUser(sender, config);
    if (senderPartnerReason) {
      return {
        visibility: "team",
        classification: config.partnerClassification,
        reason: `送信者が${senderPartnerReason}のためパートナー可区分に自動制限`,
      };
    }
  }

  for (const member of members ?? []) {
    if (member.isBot) continue;
    const memberPartnerReason = getPartnerReasonForUser(member, config);
    if (memberPartnerReason) {
      return {
        visibility: "team",
        classification: config.partnerClassification,
        reason: `${memberPartnerReason}が参加しているためパートナー可区分に自動制限`,
      };
    }
  }

  // 4. Fail-closed when channel member inspection could not complete
  if (memberLookupFailed && config.failClosedToPartner) {
    return {
      visibility: "team",
      classification: config.partnerClassification,
      reason: "メンバー一覧を取得できなかったため安全側（パートナー可区分）へフォールバック",
    };
  }

  // 5. All verified internal members
  return {
    visibility: "team",
    classification: config.employeeClassification,
    reason: channel.name
      ? `社内メンバーのみのチャンネル "#${channel.name}"（外部・ゲスト・社外ドメインなし）`
      : "社内メンバーのみのチャンネル（外部・ゲスト・社外ドメインなし）",
  };
}
