// A device-local marker, so only the device that created a space sets its
// defaults: an empty-looking space may just not have synced yet.
const markerKey = (dbId: string) => `default-backgrounds:${dbId}`;

export const requestDefaultBackgrounds = (dbId: string) => {
  try {
    localStorage.setItem(markerKey(dbId), "1");
  } catch (error) {
    console.warn("Couldn't request default backgrounds", error);
  }
};

export const takeDefaultBackgroundsRequest = (dbId: string) => {
  try {
    const requested = localStorage.getItem(markerKey(dbId)) !== null;
    localStorage.removeItem(markerKey(dbId));
    return requested;
  } catch {
    return false;
  }
};
