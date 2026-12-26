export type PrivacyKey = 'analytics' | 'errorReporting' | 'feedback'
export type AccountPrivacy = Partial<Record<PrivacyKey, boolean | 'mixed'>>
