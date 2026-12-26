<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use OCA\Sandook\AppInfo\Application;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\IRequest;

/** @template-implements IEventListener<Event> */
class SignOutListener implements IEventListener {
	public function __construct(
		private IRequest $request,
		private Bridge $bridge,
	) {
	}

	public function handle(Event $event): void {
		$token = $this->request->getCookie(Application::COOKIE);
		if ($token !== null) {
			$this->bridge->ask('POST', '/sign-out', ['token' => $token]);
			setcookie(Application::COOKIE, '', ['expires' => 1, 'path' => '/', 'httponly' => true, 'samesite' => 'Strict']);
		}
	}
}