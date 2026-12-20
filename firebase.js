import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const firebaseConfig = {
  // วางค่าจาก Firebase console ตรงนี้
  apiKey: "AIzaSyDOS4lGt3pgIg9AcJXmRidyTgnPmx5FnZU",
  authDomain: "ourlittlestore101.firebaseapp.com",
  projectId: "ourlittlestore101",
  appId: "1:835112904162:web:1ebcd9bee742026afc45bb"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// offline cache: เน็ตหลุดแล้วใช้ต่อได้ และซิงค์ให้เองเมื่อกลับมา
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});