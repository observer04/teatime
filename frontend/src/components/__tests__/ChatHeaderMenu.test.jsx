import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ChatHeaderMenu } from '../ChatHeaderMenu'
import { buildChatMenuItems } from '../../lib/conversationInfo'

function setup(options = {}) {
  const onSelect = vi.fn()
  const items = buildChatMenuItems({ isGroup: true, isMuted: false, isArchived: false, isBlocked: false, ...options })
  render(
    <div>
      <button type="button">outside</button>
      <ChatHeaderMenu items={items} onSelect={onSelect} />
    </div>,
  )
  return { onSelect, user: userEvent.setup() }
}

describe('ChatHeaderMenu', () => {
  it('is closed until the ⋮ button is clicked and exposes menu semantics', async () => {
    const { user } = setup()
    const trigger = screen.getByRole('button', { name: 'More options' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Group info', 'Search', 'Mute notifications', 'Starred messages', 'Archive chat', 'Exit group',
    ])
  })

  it('runs the chosen action and closes', async () => {
    const { user, onSelect } = setup()
    await user.click(screen.getByRole('button', { name: 'More options' }))
    await user.click(screen.getByRole('menuitem', { name: 'Group info' }))
    expect(onSelect).toHaveBeenCalledWith('info')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('closes on Escape and returns focus to the trigger', async () => {
    const { user } = setup()
    const trigger = screen.getByRole('button', { name: 'More options' })
    await user.click(trigger)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('closes on outside click', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'More options' }))
    await user.click(screen.getByRole('button', { name: 'outside' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('is keyboard operable: arrows move focus, Home/End jump, Enter activates', async () => {
    const { user, onSelect } = setup()
    const trigger = screen.getByRole('button', { name: 'More options' })
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    const items = screen.getAllByRole('menuitem')
    await vi.waitFor(() => expect(items[0]).toHaveFocus())

    await user.keyboard('{ArrowDown}')
    expect(items[1]).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(items.at(-1)).toHaveFocus() // wraps
    await user.keyboard('{Home}')
    expect(items[0]).toHaveFocus()
    await user.keyboard('{End}')
    expect(items.at(-1)).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onSelect).toHaveBeenCalledWith('exit')
  })

  it('renders mute/archive/block toggles for the current state', async () => {
    const onSelect = vi.fn()
    render(<ChatHeaderMenu items={buildChatMenuItems({ isGroup: false, isMuted: true, isArchived: true, isBlocked: true })} onSelect={onSelect} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'More options' }))
    expect(screen.getByRole('menuitem', { name: 'Unmute notifications' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Unarchive chat' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Unblock' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Contact info' })).toBeInTheDocument()
  })
})
