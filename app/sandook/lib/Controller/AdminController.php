<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook\Controller;

use OCA\Sandook\AppInfo\Application;
use OCA\Sandook\Bridge;
use OCA\Sandook\FileTypes;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\JSONResponse;
use OCP\IRequest;

/** The background work for photos. Only admins can open this, which is what Nextcloud requires unless told otherwise. */
class AdminController extends Controller {
	public function __construct(
		IRequest $request,
		private Bridge $bridge,
		private FileTypes $types,
	) {
		parent::__construct(Application::ID, $request);
	}

	public function ask(string $action, ?string $queue = null, bool $isForced = false, array $settings = [], array $schedule = []): JSONResponse {
		$question = ['action' => $action, 'isForced' => $isForced, 'settings' => (object)$settings, 'schedule' => (object)$schedule];
		if ($queue !== null) {
			$question['queue'] = $queue;
		}
		$answer = $this->bridge->ask('POST', '/admin', $question);
		return $answer === null ? new JSONResponse([], Http::STATUS_SERVICE_UNAVAILABLE) : new JSONResponse($answer);
	}

	public function getFileTypes(): JSONResponse {
		return new JSONResponse(['groups' => $this->types->getGroups()]);
	}

	public function setFileType(string $group, bool $isOn): JSONResponse {
		return new JSONResponse([], $this->types->setGroup($group, $isOn) ? Http::STATUS_OK : Http::STATUS_NOT_FOUND);
	}
}