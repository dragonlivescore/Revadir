import { describe, it, expect } from "vitest";
import { getDockMode } from "../js/ui/caddie/dock-mode.js";

describe("Caddie Dock Mode — getDockMode", () => {
  it("Còn ô trống, chưa khóa mềm -> entry", () => {
    expect(
      getDockMode({
        isHardLocked: false,
        isSoftLocked: false,
        isSoftUnlocked: false,
        allFilled: false,
        forceEntry: false
      })
    ).toBe("entry");
  });

  it("Đủ điểm cả nhóm, chưa khóa mềm, không ép sửa -> confirm", () => {
    expect(
      getDockMode({
        isHardLocked: false,
        isSoftLocked: false,
        isSoftUnlocked: false,
        allFilled: true,
        forceEntry: false
      })
    ).toBe("confirm");
  });

  it("Đủ điểm nhưng chạm chọn dòng golfer (forceEntry = true) -> quay về entry", () => {
    expect(
      getDockMode({
        isHardLocked: false,
        isSoftLocked: false,
        isSoftUnlocked: false,
        allFilled: true,
        forceEntry: true
      })
    ).toBe("entry");
  });

  it("Đã lưu đủ và khóa mềm -> locked", () => {
    expect(
      getDockMode({
        isHardLocked: false,
        isSoftLocked: true,
        isSoftUnlocked: false,
        allFilled: true,
        forceEntry: false
      })
    ).toBe("locked");
  });

  it("Đã khóa mềm rồi bấm Mở sửa -> editing", () => {
    expect(
      getDockMode({
        isHardLocked: false,
        isSoftLocked: false,
        isSoftUnlocked: true,
        allFilled: true,
        forceEntry: false
      })
    ).toBe("editing");
  });

  it("isHardLocked (khóa cứng / OFFICIAL / ARCHIVED) luôn trả về readonly", () => {
    expect(
      getDockMode({
        isHardLocked: true,
        isSoftLocked: true,
        isSoftUnlocked: true,
        allFilled: true,
        forceEntry: true
      })
    ).toBe("readonly");
  });
});
