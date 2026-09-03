import { User, Report } from '../types';
import { INITIAL_USERS, INITIAL_REPORTS } from '../data/initialData';
import {
  addReportToFirestore,
  updateReportInFirestore,
  deleteReportFromFirestore,
  saveUserToFirestore,
  saveUsersBatchToFirestore,
  deleteUserFromFirestore
} from '../lib/firebase';

const USERS_KEY = 'alazhar_lifeskill_users_v3';
const REPORTS_KEY = 'alazhar_lifeskill_reports_v3';
const CURRENT_USER_KEY = 'alazhar_lifeskill_current_user_v3';
const IS_LOGGED_IN_KEY = 'alazhar_lifeskill_is_logged_in_v3';

/**
 * Clean up legacy storage keys (v1, v2) to free up browser quota
 */
function cleanupStorage(): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('alazhar_') && !k.endsWith('_v3')) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k));
  } catch {
    // ignore
  }
}

// Run cleanup immediately on load
cleanupStorage();

/**
 * Safe wrapper for localStorage.setItem that catches QuotaExceededError
 */
function safeSetItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.warn(`[Storage] Failed to setItem for key "${key}":`, err);
    try {
      cleanupStorage();
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
}

export function getIsLoggedIn(): boolean {
  try {
    return localStorage.getItem(IS_LOGGED_IN_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setIsLoggedIn(loggedIn: boolean): void {
  safeSetItem(IS_LOGGED_IN_KEY, loggedIn ? 'true' : 'false');
}

export function logoutUser(): void {
  safeSetItem(IS_LOGGED_IN_KEY, 'false');
}

export function getUsers(): User[] {
  try {
    const data = localStorage.getItem(USERS_KEY);
    if (!data) {
      safeSetItem(USERS_KEY, JSON.stringify(INITIAL_USERS));
      return INITIAL_USERS;
    }
    const parsed: User[] = JSON.parse(data);
    
    // Ensure admin user exists
    const hasAdmin = parsed.some(u => u.role === 'admin' || u.id === 'u_admin_1');
    if (!hasAdmin) {
      parsed.unshift(INITIAL_USERS[0]);
    }

    const sanitized = parsed.map(u => {
      let newU = { ...u };
      if (!newU.status) {
        newU.status = 'approved' as const;
      }
      if (!newU.password) {
        newU.password = '123456';
      }
      return newU;
    });

    return sanitized;
  } catch {
    return INITIAL_USERS;
  }
}

export function saveUsers(users: User[]): void {
  safeSetItem(USERS_KEY, JSON.stringify(users));
  saveUsersBatchToFirestore(users);
}

export function addUser(newUser: User): User[] {
  const current = getUsers();
  // Filter out any duplicate with same ID or Email
  const filtered = current.filter(u => u.id !== newUser.id && u.email.toLowerCase() !== newUser.email.toLowerCase());
  const updated = [...filtered, newUser];
  safeSetItem(USERS_KEY, JSON.stringify(updated));
  saveUserToFirestore(newUser);
  return updated;
}

export function addUsersBatch(newUsers: User[]): { updatedUsers: User[]; addedCount: number; updatedCount: number } {
  const current = getUsers();
  const userMap = new Map<string, User>();
  
  // Seed existing users by email lowercased
  current.forEach(u => {
    userMap.set(u.email.toLowerCase(), u);
  });

  let addedCount = 0;
  let updatedCount = 0;
  const changedUsers: User[] = [];

  newUsers.forEach(newUser => {
    const key = newUser.email.toLowerCase();
    if (userMap.has(key)) {
      // Merge/update
      const existing = userMap.get(key)!;
      const mergedUser: User = {
        ...existing,
        name: newUser.name || existing.name,
        role: newUser.role || existing.role,
        className: newUser.className || existing.className,
        nisNip: newUser.nisNip || existing.nisNip,
        status: newUser.status || existing.status || 'approved',
        password: newUser.password || existing.password || '123456'
      };
      userMap.set(key, mergedUser);
      changedUsers.push(mergedUser);
      updatedCount++;
    } else {
      userMap.set(key, newUser);
      changedUsers.push(newUser);
      addedCount++;
    }
  });

  const updatedUsers = Array.from(userMap.values());
  safeSetItem(USERS_KEY, JSON.stringify(updatedUsers));
  saveUsersBatchToFirestore(changedUsers);
  return { updatedUsers, addedCount, updatedCount };
}

export function deleteUser(userId: string): void {
  const users = getUsers().filter(u => u.id !== userId);
  safeSetItem(USERS_KEY, JSON.stringify(users));
  deleteUserFromFirestore(userId);
}

export function getCurrentUser(): User {
  try {
    const data = localStorage.getItem(CURRENT_USER_KEY);
    if (data) {
      const parsed = JSON.parse(data);
      const allUsers = getUsers();
      const matched = allUsers.find(u => u.id === parsed.id);
      if (matched) return matched;
    }
  } catch {
    // fallback
  }
  const users = getUsers();
  const defaultUser = users.find(u => u.role === 'admin') || users[0] || INITIAL_USERS[0];
  safeSetItem(CURRENT_USER_KEY, JSON.stringify(defaultUser));
  return defaultUser;
}

export function setCurrentUser(user: User): void {
  safeSetItem(CURRENT_USER_KEY, JSON.stringify(user));
}

export function updateUserProfile(updatedUser: User): User {
  const users = getUsers();
  const updatedUsers = users.map(u => u.id === updatedUser.id ? updatedUser : u);
  saveUsers(updatedUsers);
  setCurrentUser(updatedUser);
  saveUserToFirestore(updatedUser);
  return updatedUser;
}

export function getReports(): Report[] {
  try {
    const data = localStorage.getItem(REPORTS_KEY);
    if (!data) {
      safeSetItem(REPORTS_KEY, JSON.stringify(INITIAL_REPORTS));
      return INITIAL_REPORTS;
    }
    return JSON.parse(data);
  } catch {
    return INITIAL_REPORTS;
  }
}

export function saveReports(reports: Report[]): void {
  if (!reports) return;

  // 1. First attempt: Try saving with full reports
  try {
    localStorage.setItem(REPORTS_KEY, JSON.stringify(reports));
    return;
  } catch (err) {
    console.warn('[Storage] Quota exceeded on full reports cache, compressing cache...', err);
  }

  // 2. Second attempt: Keep photos ONLY for the 5 most recent reports, strip photos for older reports
  try {
    const lightweightReports = reports.map((r, idx) => {
      if (idx < 5 && r.photos && r.photos.length > 0) {
        return {
          ...r,
          photos: [r.photos[0]]
        };
      }
      return {
        ...r,
        photos: []
      };
    });
    localStorage.setItem(REPORTS_KEY, JSON.stringify(lightweightReports));
    return;
  } catch (err2) {
    console.warn('[Storage] Quota still exceeded with 5 photos, falling back to text-only cache...', err2);
  }

  // 3. Third attempt: Strip ALL photos from localStorage cache
  // (Full photos remain intact in Firestore and in React memory state!)
  try {
    const textOnlyReports = reports.map(r => ({
      ...r,
      photos: []
    }));
    localStorage.setItem(REPORTS_KEY, JSON.stringify(textOnlyReports));
    return;
  } catch (err3) {
    console.warn('[Storage] Quota exceeded even for text-only reports, keeping only latest 20 reports...', err3);
  }

  // 4. Fourth attempt: Keep only latest 20 text-only reports
  try {
    const minimalReports = reports.slice(0, 20).map(r => ({
      ...r,
      photos: []
    }));
    localStorage.setItem(REPORTS_KEY, JSON.stringify(minimalReports));
  } catch (finalErr) {
    console.error('[Storage] Unable to write to localStorage. App will run safely in-memory.', finalErr);
  }
}

export function addReport(newReport: Report): Report[] {
  const reports = getReports();
  const updated = [newReport, ...reports];
  saveReports(updated);
  addReportToFirestore(newReport);
  return updated;
}

export function updateReport(updatedReport: Report): Report[] {
  const reports = getReports();
  const index = reports.findIndex(r => r.id === updatedReport.id);
  if (index !== -1) {
    reports[index] = updatedReport;
    saveReports([...reports]);
  }
  updateReportInFirestore(updatedReport);
  return getReports();
}

export function deleteReport(id: string): Report[] {
  const reports = getReports().filter(r => r.id !== id);
  saveReports(reports);
  deleteReportFromFirestore(id);
  return reports;
}

export function resetToDefaults(): void {
  safeSetItem(USERS_KEY, JSON.stringify(INITIAL_USERS));
  safeSetItem(REPORTS_KEY, JSON.stringify(INITIAL_REPORTS));
  safeSetItem(CURRENT_USER_KEY, JSON.stringify(INITIAL_USERS[0]));
}

