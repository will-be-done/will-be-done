import { takeFragmentToken } from "./fragmentToken";

// The token is kept until it is used, so it survives signing up or logging in
// first.
const storageKey = "will-be-done:pending-invite";

const read = () => {
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
};

let token = read();

const fromLink = takeFragmentToken("/invite");
if (fromLink) {
  token = fromLink;
  try {
    localStorage.setItem(storageKey, fromLink);
  } catch {
    // Without storage the invite still works in this tab.
  }
}

export function getPendingInviteToken() {
  return token;
}

export function clearPendingInviteToken() {
  token = null;
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // Nothing to clear.
  }
}
