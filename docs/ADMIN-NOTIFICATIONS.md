# RIVUNE Admin Notifications

The Admin Control Center includes an administrator-only notification page at
`/admin-notifications.php`. It sends text announcements through Firebase Cloud
Messaging HTTP v1 to the `rivune-announcements` topic.

Mandatory app-update messages remain separate and continue using
`rivune-updates`. The Admin Panel never sends to that topic.

## Firebase service-account setup

1. Open Google Cloud Console and select the same Firebase project used by the
   RIVUNE Android app (check the Android project's `google-services.json`).
2. Open **APIs & Services → Library** and enable **Firebase Cloud Messaging API**
   (`fcm.googleapis.com`).
3. Open **IAM & Admin → Service Accounts** and create a dedicated service
   account, for example `rivune-admin-notifications`.
4. Grant it the **Firebase Cloud Messaging API Admin** role
   (`roles/firebasecloudmessaging.admin`). Do not grant Owner or Editor.
5. Open the service account's **Keys** tab, choose **Add key → Create new key →
   JSON**, and download the JSON key.
6. Upload that JSON using the hosting file manager or FTP to:
   `/storage/fcm-service-account.json` in the RIVUNE website document root.
   The existing `storage/.htaccess` denies direct web access to this directory.
7. Keep the downloaded key private. Never commit it to GitHub, put it in a
   public folder, paste it into the admin form, or share it in chat. Delete
   extra local copies when the server copy is safely installed.

The sender requires PHP OpenSSL and cURL. The service-account JSON's
`project_id` selects the Firebase project; no project ID or private key is
hardcoded in the repository.

## Android client requirement

The Android app subscribes to both topics:

- `rivune-updates` for mandatory release/update notices.
- `rivune-announcements` for Admin Panel broadcasts.

It also re-subscribes after FCM token rotation. The app routes announcement
notifications to its existing **Announcements** notification channel. These
Android changes must be included in a new installed app build before existing
users can receive the new topic's announcements. Topic membership is not
retroactive for devices that have not run the updated app.

## Sending and delivery semantics

- Only an authenticated administrator can open the page or submit a send.
- POST requests require the existing admin CSRF token.
- A confirmation prompt is shown before sending.
- The server enforces a 30-second cooldown between broadcast attempts.
- The last 25 attempts are shown in the portal and stored in MySQL.
- A history status of **accepted** means FCM accepted the send request. It is
  not proof that every device received or displayed the notification.
- This first version sends immediate text notifications only. It does not
  implement scheduling, image attachments, or deep-link navigation.
- Do not use this portal to test production broadcasts. Test with a separate
  test topic/project before sending to the real announcements audience.

## Delivery troubleshooting (device side)

An FCM "accepted" status never proves display. If one phone does not receive:

1. Notifications allowed for RIVUNE (Android 13+ permission; the app re-asks once and then links to system settings).
2. RIVUNE opened at least once since installing a build that subscribes to `rivune-announcements`.
3. Battery set to Unrestricted / auto-start allowed (Xiaomi, Oppo, Realme, Vivo, Huawei, OnePlus, Samsung). The app suggests this once on those phones.
4. Not force-stopped; Google Play services present and not background-restricted.
5. Network does not block FCM (ports 5228-5230); test on mobile data.
6. Channel "RIVUNE Announcements" not blocked and Do Not Disturb off.

Phones without Google Play services (for example recent Huawei, some custom ROMs) cannot receive FCM pushes at all.
