<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use OCA\Sandook\AppInfo\Application;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Util;

/**
 * Gives every page Sandook's look and words, also signing in and public links.
 *
 * @template-implements IEventListener<Event>
 */
class ThemeListener implements IEventListener {
	public function handle(Event $event): void {
		Util::addStyle(Application::ID, 'everywhere');
		Util::addInitScript(Application::ID, 'words');
	}
}
