type CapabilityState = { id: number; isActive: boolean };

export function calculateDesignerCompatibilityPercent(
  requiredCapabilities: CapabilityState[],
  designerCapabilities: CapabilityState[] | null,
): number | null {
  if (
    !designerCapabilities ||
    !requiredCapabilities.length ||
    requiredCapabilities.some((capability) => !capability.isActive)
  ) {
    return null;
  }

  const requiredIds = new Set(requiredCapabilities.map((capability) => capability.id));
  const activeDesignerIds = new Set(
    designerCapabilities
      .filter((capability) => capability.isActive)
      .map((capability) => capability.id),
  );
  const matchedCount = [...requiredIds].filter((id) => activeDesignerIds.has(id)).length;
  return Math.round((matchedCount / requiredIds.size) * 100);
}
