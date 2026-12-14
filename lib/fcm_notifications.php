<?php
declare(strict_types=1);

/** Firebase Cloud Messaging HTTP v1 sender. Credentials stay outside the repository. */
function rivune_fcm_history_ensure(PDO $pdo): bool {
  static $ready = null;
  if ($ready !== null) return $ready;
  try {
    $pdo->exec("CREATE TABLE IF NOT EXISTS admin_notifications (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      title VARCHAR(120) NOT NULL,
      message VARCHAR(1000) NOT NULL,
      image_url VARCHAR(500) NULL,
      deep_link VARCHAR(255) NULL,
      topic VARCHAR(80) NOT NULL,
      status VARCHAR(16) NOT NULL,
      fcm_message_name VARCHAR(255) NULL,
      response_summary VARCHAR(255) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_admin_notifications_created (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    $ready = true;
  } catch (Throwable $e) { $ready = false; }
  return $ready;
}

function rivune_fcm_access_token(array $service): string {
  if (!function_exists('openssl_sign') || !function_exists('curl_init')) throw new RuntimeException('PHP OpenSSL and cURL extensions must be enabled.');
  $email = (string)($service['client_email'] ?? '');
  $privateKey = (string)($service['private_key'] ?? '');
  $tokenUri = (string)($service['token_uri'] ?? 'https://oauth2.googleapis.com/token');
  if ($email === '' || $privateKey === '' || !filter_var($email, FILTER_VALIDATE_EMAIL) || $tokenUri !== 'https://oauth2.googleapis.com/token') throw new RuntimeException('Firebase service-account JSON is incomplete or invalid.');
  $now = time();
  $b64 = static function(string $value): string { return rtrim(strtr(base64_encode($value), '+/', '-_'), '='); };
  $header = $b64(json_encode(['alg'=>'RS256','typ'=>'JWT'], JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR));
  $claims = $b64(json_encode(['iss'=>$email,'scope'=>'https://www.googleapis.com/auth/firebase.messaging','aud'=>$tokenUri,'iat'=>$now,'exp'=>$now+3600], JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR));
  $unsigned = $header.'.'.$claims;
  $signature = '';
  if (!openssl_sign($unsigned, $signature, $privateKey, OPENSSL_ALGO_SHA256)) throw new RuntimeException('Could not sign Firebase access token. Check the service-account private key.');
  $ch = curl_init($tokenUri);
  curl_setopt_array($ch, [CURLOPT_POST=>true,CURLOPT_POSTFIELDS=>http_build_query(['grant_type'=>'urn:ietf:params:oauth:grant-type:jwt-bearer','assertion'=>$unsigned.'.'.$b64($signature)]),CURLOPT_RETURNTRANSFER=>true,CURLOPT_CONNECTTIMEOUT=>10,CURLOPT_TIMEOUT=>20,CURLOPT_HTTPHEADER=>['Content-Type: application/x-www-form-urlencoded']]);
  $raw = curl_exec($ch); $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE); $curlError = curl_error($ch); curl_close($ch);
  if (!is_string($raw) || $status < 200 || $status >= 300) throw new RuntimeException('Firebase authentication failed (HTTP '.$status.'). '.substr($curlError ?: (is_string($raw) ? strip_tags($raw) : 'No response'),0,180));
  $decoded = json_decode($raw,true); $token = is_array($decoded) ? (string)($decoded['access_token'] ?? '') : '';
  if ($token === '') throw new RuntimeException('Firebase did not return an access token.');
  return $token;
}

function rivune_fcm_send_announcement(PDO $pdo,string $title,string $message,?string $imageUrl,?string $deepLink): array {
  if (!rivune_fcm_history_ensure($pdo)) throw new RuntimeException('Notification history table is unavailable.');
  // Serialise sends so two simultaneous requests cannot both pass the cooldown check.
  $locked = (int)$pdo->query("SELECT GET_LOCK('rivune_announcement_send', 0)")->fetchColumn() === 1;
  if (!$locked) throw new RuntimeException('Another announcement is being sent. Please wait a moment.');
  try { return rivune_fcm_send_announcement_locked($pdo,$title,$message,$imageUrl,$deepLink); }
  finally { try { $pdo->query("SELECT RELEASE_LOCK('rivune_announcement_send')")->closeCursor(); } catch (Throwable $e) {} }
}

function rivune_fcm_send_announcement_locked(PDO $pdo,string $title,string $message,?string $imageUrl,?string $deepLink): array {
  $recent = (int)$pdo->query("SELECT COUNT(*) FROM admin_notifications WHERE created_at > DATE_SUB(CURRENT_TIMESTAMP, INTERVAL 30 SECOND)")->fetchColumn();
  if ($recent > 0) throw new RuntimeException('Please wait 30 seconds between announcement sends to prevent accidental duplicate broadcasts.');
  $credentialPath = dirname(__DIR__).'/storage/fcm-service-account.json';
  if (!is_file($credentialPath) || is_link($credentialPath)) throw new RuntimeException('Firebase credentials are not installed. Upload the service-account JSON to storage/fcm-service-account.json using FTP or the hosting file manager.');
  $rawService = @file_get_contents($credentialPath); $service = is_string($rawService) ? json_decode($rawService,true) : null;
  if (!is_array($service) || empty($service['project_id'])) throw new RuntimeException('Firebase service-account JSON could not be read.');
  $project = (string)$service['project_id']; if (!preg_match('/^[a-z0-9-]+$/',$project)) throw new RuntimeException('Firebase project ID is invalid.');
  $topic = 'rivune-announcements'; $notification = ['title'=>$title,'body'=>$message];
  $data = ['type'=>'announcement','category'=>'announcement','title'=>$title,'body'=>$message];
  $payload = ['message'=>['topic'=>$topic,'notification'=>$notification,'data'=>$data,'android'=>['priority'=>'HIGH','ttl'=>'604800s','notification'=>['channel_id'=>'rivune_announcements_v2','icon'=>'ic_stat_rivune','color'=>'#6844C5']]]];
  $token = rivune_fcm_access_token($service);
  $ch = curl_init('https://fcm.googleapis.com/v1/projects/'.rawurlencode($project).'/messages:send');
  curl_setopt_array($ch,[CURLOPT_POST=>true,CURLOPT_POSTFIELDS=>json_encode($payload,JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR),CURLOPT_RETURNTRANSFER=>true,CURLOPT_CONNECTTIMEOUT=>10,CURLOPT_TIMEOUT=>25,CURLOPT_HTTPHEADER=>['Authorization: Bearer '.$token,'Content-Type: application/json']]);
  $raw = curl_exec($ch); $status = (int)curl_getinfo($ch,CURLINFO_HTTP_CODE); $curlError = curl_error($ch); curl_close($ch);
  $decoded = is_string($raw) ? json_decode($raw,true) : null;
  $ok = $status >= 200 && $status < 300 && is_array($decoded) && !empty($decoded['name']);
  $summary = $ok ? 'Accepted by FCM.' : substr($curlError ?: (is_string($raw) ? preg_replace('/\s+/',' ',strip_tags($raw)) : 'No response'),0,240);
  $insert = $pdo->prepare('INSERT INTO admin_notifications (title,message,image_url,deep_link,topic,status,fcm_message_name,response_summary) VALUES (?,?,?,?,?,?,?,?)');
  $insert->execute([$title,$message,$imageUrl,$deepLink,$topic,$ok?'accepted':'failed',$ok?(string)$decoded['name']:null,$summary]);
  if (function_exists('rivune_admin_log')) rivune_admin_log($pdo,'notification',$ok?'success':'failure',($ok?'Announcement accepted by FCM: ':'Announcement send failed: ').$title);
  if (!$ok) throw new RuntimeException('FCM did not accept the notification (HTTP '.$status.'). '.$summary);
  return ['id'=>(int)$pdo->lastInsertId(),'message_name'=>(string)$decoded['name'],'topic'=>$topic];
}
