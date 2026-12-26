<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook\Controller;

use OCA\Sandook\AppInfo\Application;
use OCA\Sandook\Bridge;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\JSONResponse;
use OCP\IRequest;

/** The background work for photos. Only admins can open this, which is what Nextcloud requires unless told otherwise. */
class AdminController extends Controller {
	public function __construct(
		IRequest $request,
		private Bridge $bridge,
	) {
		parent::__construct(Application::ID, $request);
	}

	public function ask(string $action, ?string $queue = null, bool $isForced = false, array $settings = []): JSONResponse {
		$question = ['action' => $action, 'isForced' => $isForced, 'settings' => (object)$settings];
		if ($queue !== null) {
			$question['queue'] = $queue;
		}
		$answer = $this->bridge->ask('POST', '/admin', $question);
		return $answer === null ? new JSONResponse([], Http::STATUS_SERVICE_UNAVAILABLE) : new JSONResponse($answer);
	}
}