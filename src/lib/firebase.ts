import { initializeApp } from 'firebase/app';
import { 
  getAuth, 
  GoogleAuthProvider, 
  signInWithPopup, 
  signOut,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  linkWithCredential,
  EmailAuthProvider,
  updatePassword,
  User
} from 'firebase/auth';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  getDocFromServer,
} from 'firebase/firestore';

const env = (import.meta as any).env || {};

// Optional local fallback config. This file is gitignored and absent in
// production builds (e.g. Vercel), so it is loaded via import.meta.glob —
// which resolves to an empty object when the file is missing instead of
// failing the build. Production relies entirely on the VITE_FIREBASE_* env
// vars below; the file only serves local development.
const appletModules = ((import.meta as any).glob?.('../../firebase-applet-config.json', { eager: true }) || {}) as Record<string, { default: Record<string, string> }>;
const appletConfig: Record<string, string> = Object.values(appletModules)[0]?.default ?? {};

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || appletConfig.apiKey,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || appletConfig.authDomain,
  projectId: env.VITE_FIREBASE_PROJECT_ID || appletConfig.projectId,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || appletConfig.storageBucket,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || appletConfig.messagingSenderId,
  appId: env.VITE_FIREBASE_APP_ID || appletConfig.appId,
  firestoreDatabaseId: env.VITE_FIREBASE_FIRESTORE_DATABASE_ID || appletConfig.firestoreDatabaseId,
};

const app = initializeApp(firebaseConfig);

// Keep a persistent on-device cache. Without it, every page load re-reads every
// document behind every live listener (all claimed leads, all projects and
// events), which is what burns through the Firestore daily read quota. With it,
// listeners reattached within ~30 minutes are billed only for documents that
// changed since, and repeat visits start from the cached copy.
// Initialize Firestore without passing "(default)" as a custom named database.
const firestoreSettings = {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
};
export const db = (firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)')
  ? initializeFirestore(app, firestoreSettings, firebaseConfig.firestoreDatabaseId)
  : initializeFirestore(app, firestoreSettings);

export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export const signInWithGoogle = () => signInWithPopup(auth, googleProvider);
export const logout = () => signOut(auth);

/**
 * Resolves a username or email identifier into the user's primary email address.
 */
export async function resolveEmailFromIdentifier(identifier: string): Promise<string> {
  const trimmed = identifier.trim();
  if (!trimmed) throw new Error("Please enter an email or username.");
  
  // If it already looks like an email, use it directly
  if (trimmed.includes('@')) {
    return trimmed.toLowerCase();
  }

  const cleanUsername = trimmed.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!cleanUsername) throw new Error("Invalid username format.");

  // 1. Try reading public usernames index collection in Firestore
  try {
    const userMapDoc = await getDoc(doc(db, 'usernames', cleanUsername));
    if (userMapDoc.exists() && userMapDoc.data()?.email) {
      return userMapDoc.data().email;
    }
  } catch (err) {
    console.warn("Direct Firestore username lookup skipped/failed, trying backend API:", err);
  }

  // 2. Fallback to server endpoint
  try {
    const res = await fetch('/api/auth/lookup-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: cleanUsername })
    });
    if (res.ok) {
      const data = await res.json();
      if (data.email) return data.email;
    }
  } catch (err) {
    console.warn("Backend username lookup error:", err);
  }

  throw new Error(`No account found for username "${trimmed}". Please sign in with your email or check the username.`);
}

/**
 * Signs in using either a username or an email address + password.
 */
export async function signInWithUsernameOrEmail(identifier: string, password: string) {
  const email = await resolveEmailFromIdentifier(identifier);
  return await signInWithEmailAndPassword(auth, email, password);
}

/**
 * Sends a password reset email using either a username or an email address.
 */
export async function resetPasswordForUser(identifier: string) {
  const email = await resolveEmailFromIdentifier(identifier);
  await sendPasswordResetEmail(auth, email);
  return email;
}

/**
 * Checks if the user currently has password authentication linked.
 */
export function hasPasswordLogin(user: User | null): boolean {
  if (!user) return false;
  return user.providerData.some(p => p.providerId === 'password');
}

/**
 * Checks if the user currently has Google authentication linked.
 */
export function hasGoogleLogin(user: User | null): boolean {
  if (!user) return false;
  return user.providerData.some(p => p.providerId === 'google.com');
}

/**
 * Sets up or updates direct username & password authentication for the current account.
 * Links the credentials to the exact same Firebase Auth user so all projects, leads,
 * and data stay intact.
 */
export async function setupDirectPasswordLogin(password: string, username?: string) {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.email) {
    throw new Error("No active signed-in user found. Please sign in first.");
  }

  if (password.length < 6) {
    throw new Error("Password must be at least 6 characters long.");
  }

  const cleanUsername = username ? username.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') : null;

  // If a username is requested, verify availability
  if (cleanUsername) {
    try {
      const existing = await getDoc(doc(db, 'usernames', cleanUsername));
      if (existing.exists() && existing.data()?.uid !== currentUser.uid) {
        throw new Error(`Username "${cleanUsername}" is already taken by another account. Please choose a different username.`);
      }
    } catch (e: any) {
      if (e.message && e.message.includes('already taken')) throw e;
    }
  }

  const alreadyHasPassword = hasPasswordLogin(currentUser);

  if (!alreadyHasPassword) {
    // Link email & password credential to existing Google account
    const credential = EmailAuthProvider.credential(currentUser.email, password);
    await linkWithCredential(currentUser, credential);
  } else {
    // Update existing password
    await updatePassword(currentUser, password);
  }

  // Record username in user document & index
  const updates: Record<string, any> = {
    hasPasswordLogin: true,
  };
  if (cleanUsername) {
    updates.username = cleanUsername;
  }

  await setDoc(doc(db, 'users', currentUser.uid), updates, { merge: true });

  if (cleanUsername) {
    await setDoc(doc(db, 'usernames', cleanUsername), {
      uid: currentUser.uid,
      email: currentUser.email,
      displayName: currentUser.displayName || cleanUsername,
      updatedAt: new Date().toISOString()
    });
  }

  return { success: true, email: currentUser.email, username: cleanUsername };
}

// Validate Connection
async function testConnection() {
  try {
    await getDocFromServer(doc(db, '_connection_test_', 'test'));
    console.log("Firebase Firestore connection verified.");
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error("Please check your Firebase configuration.");
    }
  }
}
void testConnection();
