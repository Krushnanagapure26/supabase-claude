import { sqlSignUpUser, sqlSignInUser } from './sqlClient.js';

const SESSION_KEY = 'taskflow_current_user';
const listeners = [];

export function getCurrentUser() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function setCurrentUser(user) {
  if (user) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(user));
  } else {
    localStorage.removeItem(SESSION_KEY);
  }
  notifyAuthChange(user);
}

function notifyAuthChange(user) {
  listeners.forEach(cb => {
    try { cb(user); } catch (e) { console.error('Auth listener error', e); }
  });
}

export async function signUp(email, password) {
  if (!email || !password) throw new Error('Email and password are required.');
  const user = await sqlSignUpUser(email, password);
  setCurrentUser(user);
  return user;
}

export async function signIn(email, password) {
  if (!email || !password) throw new Error('Email and password are required.');
  const user = await sqlSignInUser(email, password);
  setCurrentUser(user);
  return user;
}

export async function signOut() {
  setCurrentUser(null);
}

export function onAuthChange(cb) {
  listeners.push(cb);
  // Immediately emit current user state
  const currentUser = getCurrentUser();
  cb(currentUser);

  return () => {
    const idx = listeners.indexOf(cb);
    if (idx !== -1) listeners.splice(idx, 1);
  };
}
