import type { OTP_PURPOSE } from './constants';

/** A code purpose; only the two purposes SellerDesk issues codes for are accepted. */
export type OtpPurpose = (typeof OTP_PURPOSE)[keyof typeof OTP_PURPOSE];
