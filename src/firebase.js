import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";
import { getMessaging, getToken, onMessage } from "firebase/messaging";

const firebaseConfig = {
  apiKey: "AIzaSyDAmZFWDNeSoyqMSI4PTC1AG7kZptF1sZE",
  authDomain: "derniere-debout.firebaseapp.com",
  databaseURL: "https://derniere-debout-default-rtdb.firebaseio.com",
  projectId: "derniere-debout",
  storageBucket: "derniere-debout.firebasestorage.app",
  messagingSenderId: "184621076495",
  appId: "1:184621076495:web:65cdc959f2f20730e4d37a"
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);

let messaging = null;
try {
  messaging = getMessaging(app);
} catch (e) {}
export { messaging, getToken, onMessage };
