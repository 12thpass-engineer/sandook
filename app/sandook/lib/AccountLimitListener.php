<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use OCP\AppFramework\OCS\OCSForbiddenException;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Group\Events\BeforeUserAddedEvent;
use OCP\HintException;
use OCP\IDBConnection;
use OCP\User\Events\BeforeUserCreatedEvent;

/**
 * Sandook is for one admin and five other people.
 *
 * @template-implements IEventListener<Event>
 */
class AccountLimitListener implements IEventListener {
	public const ADMINS = 1;
	public const OTHERS = 5;

	public function __construct(
		private IDBConnection $database,
	) {
	}

	public function handle(Event $event): void {
		if ($event instanceof BeforeUserCreatedEvent && $this->count('users') >= self::ADMINS + self::OTHERS) {
			$text = 'Sandook is for one admin and five other people. Delete an account before you add another one.';
			throw new HintException($text, $text);
		}
		if ($event instanceof BeforeUserAddedEvent && $event->getGroup()->getGID() === 'admin' && $this->count('group_user', 'gid', 'admin') >= self::ADMINS) {
			throw new OCSForbiddenException('Sandook has one admin.');
		}
	}

	private function count(string $table, ?string $column = null, ?string $value = null): int {
		$query = $this->database->getQueryBuilder();
		$query->select($query->func()->count('*'))->from($table);
		if ($column !== null) {
			$query->where($query->expr()->eq($column, $query->createNamedParameter($value)));
		}
		$result = $query->executeQuery();
		$count = (int)$result->fetchOne();
		$result->closeCursor();
		return $count;
	}
}