// SellerDesk / Desktop density, Desktop compact. Values are CSS pixels for wide web only.
export const desktopDensity = {
  space: { 4: 4, 8: 8, 12: 12, 16: 16, 20: 20, 24: 24, 28: 28, 32: 32, 40: 40 },
  shell: {
    sidebar: 232,
    sidebarCollapsed: 64,
    header: 64,
    pagePadding: 24,
    workspaceGap: 8,
    listMin: 280,
    threadMin: 408,
    detailMin: 304,
  },
  nav: { row: 40, gap: 4 },
  control: { default: 40, large: 44, input: 40 },
  icon: { default: 20 },
  type: { hero: 32, page: 28, section: 18, body: 14, secondary: 13, caption: 12 },
  leading: { hero: 40, page: 36, section: 24, body: 20, caption: 16 },
  card: { padding: 16 },
  inbox: {
    conversationRow: 64,
    conversationHeader: 64,
    composerPadding: 12,
    avatar: 36,
    customerAvatar: 56,
    cardMin: 260,
  },
} as const;
