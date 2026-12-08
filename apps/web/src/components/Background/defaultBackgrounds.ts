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

export const hasDefaultBackgroundsRequest = (dbId: string) => {
  try {
    return localStorage.getItem(markerKey(dbId)) !== null;
  } catch {
    return false;
  }
};

export const clearDefaultBackgroundsRequest = (dbId: string) => {
  try {
    localStorage.removeItem(markerKey(dbId));
  } catch (error) {
    console.warn("Couldn't clear the default backgrounds request", error);
  }
};
