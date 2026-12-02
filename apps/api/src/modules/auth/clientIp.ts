export const authClientIpHeader = 'x-sellerdesk-client-ip';

export function withAuthClientIp(request: Request, address: string | undefined): Request {
  const headers = new Headers(request.headers);
  headers.delete(authClientIpHeader);
  if (address) {
    headers.set(authClientIpHeader, address);
  }
  return new Request(request, { headers });
}
