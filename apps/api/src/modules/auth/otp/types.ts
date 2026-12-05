import type { OTP_PURPOSE } from './constants';

/** A purpose SellerDesk issues email codes for. */
export type OtpPurpose = (typeof OTP_PURPOSE)[keyof typeof OTP_PURPOSE];
