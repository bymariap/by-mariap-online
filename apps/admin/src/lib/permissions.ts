export function hasPermission(owned: readonly string[], required: string): boolean {
  return owned.some((permission) => {
    if (permission === "*" || permission === required) return true;

    const [ownedResource, ownedAction, ownedScope] = permission.split(":");
    const [requiredResource, requiredAction, requiredScope] = required.split(":");
    return (
      ownedResource === requiredResource &&
      ownedAction === requiredAction &&
      !ownedScope &&
      Boolean(requiredScope)
    );
  });
}
