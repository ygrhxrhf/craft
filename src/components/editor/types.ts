import type { PageStyle } from './themes/page-style';

/**
 * 统一的 onUpdate 载荷类型，供 DocumentEditor、RightPanel、StyleTab 共用。
 * 避免四处逐字重复同一 10 字段结构（G1667 / 组件使用指南 §4）。
 */
export type OnUpdateData = {
  title?: string;
  icon?: string | null;
  coverImage?: string | null;
  coverType?: string | null;
  coverImages?: string[];
  coverShuffle?: boolean;
  coverFrame?: { x: number; y: number; scale: number };
  coverCropMask?: string | null;
  coverWidth?: number | null;
  coverAspect?: number | null;
  coverRawWidth?: number | null;
  coverRawAspect?: number | null;
  width?: string | null;
  pageStylePatch?: Partial<PageStyle>;
};