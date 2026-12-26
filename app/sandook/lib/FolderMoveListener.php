<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Files\Events\Node\BeforeNodeDeletedEvent;
use OCP\Files\Events\Node\BeforeNodeRenamedEvent;
use OCP\Files\Folder;

/**
 * Windows can't rename or delete a folder while one of its photos is being read.
 *
 * @template-implements IEventListener<Event>
 */
class FolderMoveListener implements IEventListener {
	private bool $isHolding = false;

	public function __construct(
		private Bridge $bridge,
	) {
	}

	public function handle(Event $event): void {
		$folder = match (true) {
			$event instanceof BeforeNodeRenamedEvent => $event->getSource(),
			$event instanceof BeforeNodeDeletedEvent => $event->getNode(),
			default => null,
		};
		if ($folder instanceof Folder && !$this->isHolding) {
			$this->isHolding = true;
			$this->bridge->ask('POST', '/hold', []);
			// Also when renaming fails halfway.
			register_shutdown_function(fn () => $this->bridge->ask('POST', '/release', []));
		}
	}
}