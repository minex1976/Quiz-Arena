// QuizArena Firebase Web configuration.
// This browser API key is public app configuration, not a server secret.
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import { getAnalytics, isSupported } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-analytics.js";

export const firebaseConfig = {
  apiKey: "AIzaSyD2Zs82mSSuTlTZcUXgHC_z6LbZlV9rItk",
  authDomain: "quizarena-85a3f.firebaseapp.com",
  databaseURL: "https://quizarena-85a3f-default-rtdb.firebaseio.com",
  projectId: "quizarena-85a3f",
  storageBucket: "quizarena-85a3f.firebasestorage.app",
  messagingSenderId: "345354767806",
  appId: "1:345354767806:web:433584c1164d8008163def",
  measurementId: "G-P33S7P1CGC"
};

export const firebaseApp = initializeApp(firebaseConfig);
// Analytics is optional and is not required for competition data operations.
export const analyticsPromise = isSupported()
  .then(supported => supported ? getAnalytics(firebaseApp) : null)
  .catch(() => null);
