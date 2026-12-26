<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Files\File;
use OCP\Share\Events\BeforeShareCreatedEvent;

/** @template-implements IEventListener<BeforeShareCreatedEvent> */
class ShareCheckListener implements IEventListener {
	public function __construct(
		private FileTypes $types,
	) {
	}

	public function handle(Event $event): void {
		if ($event instanceof BeforeShareCreatedEvent && $event->getShare()->getNode() instanceof File && !$this->types->isAllowed($event->getShare()->getNode()->getName())) {
			$event->setError('This kind of file can\'t be shared.');
			$event->stopPropagation();
		}
	}
}