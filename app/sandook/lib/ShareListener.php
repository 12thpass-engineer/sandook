<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use OCA\Sandook\AppInfo\Application;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Files\Folder;
use OCP\IGroupManager;
use OCP\Notification\IManager;
use OCP\Share\Events\ShareCreatedEvent;
use OCP\Share\IShare;

/**
 * Tells people that a folder was shared with them.
 *
 * @template-implements IEventListener<ShareCreatedEvent>
 */
class ShareListener implements IEventListener {
	public function __construct(
		private IManager $notifications,
		private IGroupManager $groups,
	) {
	}

	public function handle(Event $event): void {
		if (!$event instanceof ShareCreatedEvent || !$event->getShare()->getNode() instanceof Folder) {
			return;
		}
		$share = $event->getShare();
		$receivers = match ($share->getShareType()) {
			IShare::TYPE_USER => [$share->getSharedWith()],
			IShare::TYPE_GROUP => array_map(fn ($user) => $user->getUID(), $this->groups->get($share->getSharedWith())?->getUsers() ?? []),
			default => [],
		};
		foreach (array_diff($receivers, [$share->getSharedBy(), $share->getShareOwner()]) as $receiver) {
			$notification = $this->notifications->createNotification();
			$notification->setApp(Application::ID)
				->setUser($receiver)
				->setDateTime(new \DateTime())
				->setObject('folder', (string)$share->getNodeId())
				->setSubject('shared', ['by' => $share->getSharedBy(), 'folder' => $share->getNode()->getName()]);
			$this->notifications->notify($notification);
		}
	}
}