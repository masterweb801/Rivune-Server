<?php
declare(strict_types=1);
require __DIR__.'/lib/bootstrap.php';
require_once __DIR__.'/lib/admin_logs.php';
require_once __DIR__.'/lib/fcm_notifications.php';
require_admin();
$error=''; $notice='';
if ($_SERVER['REQUEST_METHOD']==='POST') {
  csrf_check();
  if (($_POST['action']??'')==='send_announcement') {
    $title=trim((string)($_POST['title']??'')); $message=trim((string)($_POST['message']??''));
    $image=trim((string)($_POST['image_url']??'')); $deepLink=trim((string)($_POST['deep_link']??''));
    if ($title==='' || strlen($title)>120) $error='Enter a title (maximum 120 characters).';
    elseif ($message==='' || strlen($message)>1000) $error='Enter a message (maximum 1,000 characters).';
    elseif ($image!=='' && (!filter_var($image,FILTER_VALIDATE_URL) || strtolower((string)parse_url($image,PHP_URL_SCHEME))!=='https')) $error='The image must be a valid HTTPS URL.';
    elseif ($deepLink!=='' && (strlen($deepLink)>255 || $deepLink[0]!=='/' || str_starts_with($deepLink,'//') || preg_match('/[\r\n]/',$deepLink))) $error='The deep link must be an internal app path beginning with one slash.';
    else {
      try { $result=rivune_fcm_send_announcement($pdo,$title,$message,$image!==''?$image:null,$deepLink!==''?$deepLink:null); $notice='Notification accepted by Firebase for rivune-announcements. History entry #'.$result['id'].'.'; }
      catch (Throwable $e) { $error=$e->getMessage(); }
    }
  }
}
$historyReady=rivune_fcm_history_ensure($pdo); $history=[];
if ($historyReady) { try { $history=$pdo->query('SELECT id,title,message,topic,status,response_summary,created_at FROM admin_notifications ORDER BY id DESC LIMIT 25')->fetchAll(); } catch (Throwable $e) { $historyReady=false; } }
$adminActivePage='notifications';
?><!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>RIVUNE | Notifications</title><link rel="icon" type="image/png" href="/public/assets/rivune-logo.png">
<link rel="stylesheet" href="assets/css/tokens.css?v=design-tokens-2"><link rel="stylesheet" href="assets/css/app.css?v=app-core-5"><link rel="stylesheet" href="assets/css/controls.css?v=controls-1"><link rel="stylesheet" href="assets/css/forms.css?v=forms-1"><link rel="stylesheet" href="assets/css/admin.css?v=admin-module-2">
<style>
.notification-form{display:grid;gap:14px;max-width:760px}.notification-form label{display:grid;gap:7px;font-size:12px;font-weight:700}.notification-form input,.notification-form textarea{width:100%;box-sizing:border-box}.notification-form textarea{min-height:112px;resize:vertical}.notification-help{font-size:11px;line-height:1.6;color:var(--muted)}.notification-history{display:grid;gap:10px}.notification-entry{padding:14px;border:1px solid var(--line);border-radius:12px;background:var(--surface);min-width:0}.notification-entry-head{display:flex;justify-content:space-between;gap:12px;align-items:center}.notification-entry p{margin:8px 0;color:var(--muted);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}.notification-entry small{color:var(--muted);font-size:10px}.notification-status{font-size:10px;font-weight:800;text-transform:uppercase}.notification-status.accepted{color:var(--good)}.notification-status.failed{color:var(--danger)}.notification-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
</style></head><body><main class="admin-wrap">
<?php require __DIR__.'/lib/admin_navigation.php'; ?>
<div class="section-head"><div><p class="eyebrow">COMMUNICATION</p><h1>Notifications</h1><p class="muted">Send announcements to Android devices subscribed to RIVUNE announcements.</p></div></div>
<?php if($error!==''): ?><p class="error"><?= h($error) ?></p><?php endif; ?><?php if($notice!==''): ?><p class="success"><?= h($notice) ?></p><?php endif; ?>
<section class="admin-storage-panel"><div class="admin-panel-title"><div><h2>Compose announcement</h2><p class="muted">Audience: all Android devices subscribed to this topic.</p></div><span class="admin-status neutral">rivune-announcements</span></div>
<div class="notification-help admin-warning">Separate from mandatory app updates. This portal never sends to rivune-updates or changes update requirements. Firebase acceptance does not guarantee immediate display on every device.</div>
<form method="post" class="form notification-form" id="announcement-form">
<input type="hidden" name="csrf" value="<?= h(csrf_token()) ?>"><input type="hidden" name="action" value="send_announcement">
<label>Notification title<input name="title" maxlength="120" required placeholder="What's new on RIVUNE?"></label>
<label>Message<textarea name="message" maxlength="1000" required placeholder="Write your announcement..."></textarea></label>
<label>Image URL <span class="notification-help">(Optional · HTTPS image URL)</span><input name="image_url" type="url" inputmode="url" placeholder="https://example.com/announcement.jpg"></label>
<label>App deep link <span class="notification-help">(Optional · internal path, e.g. /?view=library)</span><input name="deep_link" maxlength="255" placeholder="/?view=library"></label>
<div class="notification-actions"><button class="primary" type="submit" onclick="return confirm('Send this announcement to all devices subscribed to rivune-announcements?');">Send to everyone</button><span class="notification-help">Confirmation is required before sending.</span></div>
</form></section>
<section class="admin-storage-panel"><div class="admin-panel-title"><div><h2>Notification history</h2><p class="muted">Latest 25 send attempts.</p></div></div>
<?php if(!$historyReady): ?><p class="error">Notification history is unavailable. Check database permissions.</p>
<?php elseif(!$history): ?><p class="muted">No announcements have been sent yet.</p>
<?php else: ?><div class="notification-history"><?php foreach($history as $item): ?><article class="notification-entry"><div class="notification-entry-head"><strong><?= h((string)$item['title']) ?></strong><span class="notification-status <?= h((string)$item['status']) ?>"><?= h((string)$item['status']) ?></span></div><p><?= h((string)$item['message']) ?></p><small><?= h((string)$item['topic']) ?> · <?= h(date('M j, Y · g:i A',strtotime((string)$item['created_at'])?:time())) ?> · #<?= (int)$item['id'] ?></small><?php if(!empty($item['response_summary'])): ?><p><?= h((string)$item['response_summary']) ?></p><?php endif; ?></article><?php endforeach; ?></div><?php endif; ?>
</section></main></body></html>
