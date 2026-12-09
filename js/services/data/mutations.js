/**
 * Tổ hợp các module chuẩn hóa & ghi dữ liệu giải đấu:
 * - `mutations-common.js` : Chuẩn hóa, bộ đệm cục bộ, helper ghi 3-DB chung & thao tác toàn giải
 * - `mutations-stroke.js` : Thao tác Đấu Gậy (Flight)
 * - `mutations-match.js`  : Thao tác Đối Kháng (Match Play)
 */

import { mutationsCommonMixin } from "./mutations-common.js";
import { mutationsStrokeMixin } from "./mutations-stroke.js";
import { mutationsMatchMixin } from "./mutations-match.js";

export const mutationsMixin = {
  ...mutationsCommonMixin,
  ...mutationsStrokeMixin,
  ...mutationsMatchMixin
};
