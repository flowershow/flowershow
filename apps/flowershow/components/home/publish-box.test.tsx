import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublishBox } from './publish-box';

afterEach(cleanup);

function setup() {
  const onPublishText = vi.fn();
  const onPublishFiles = vi.fn();
  function Box() {
    const [text, setText] = useState('');
    return (
      <PublishBox
        text={text}
        onTextChange={setText}
        onPublishText={() => onPublishText(text)}
        onPublishFiles={onPublishFiles}
        onExample={() => setText('# Example')}
      />
    );
  }
  render(<Box />);
  return {
    onPublishText,
    onPublishFiles,
    box: screen.getByLabelText('Text to publish'),
    publish: screen.getByRole('button', { name: 'Publish' }),
  };
}

const drop = (el: Element, files: File[], types = ['Files']) =>
  fireEvent.drop(el, { dataTransfer: { files, types } });

describe('PublishBox', () => {
  it('publishes typed text, and not blank text', () => {
    const { box, publish, onPublishText } = setup();
    expect(publish).toBeDisabled();
    fireEvent.change(box, { target: { value: '  \n' } });
    expect(publish).toBeDisabled();
    fireEvent.change(box, { target: { value: '# Hi' } });
    fireEvent.click(publish);
    expect(onPublishText).toHaveBeenCalledWith('# Hi');
  });

  it('fills the box with an example', () => {
    const { box } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Try an example' }));
    expect(box).toHaveValue('# Example');
    // It never replaces text that is already there
    expect(
      screen.getByRole('button', { name: 'Try an example' }),
    ).toBeDisabled();
  });

  it('publishes files dropped on the text box', () => {
    const { box, onPublishFiles } = setup();
    const file = new File(['# Hi'], 'notes.md');
    drop(box, [file]);
    expect(onPublishFiles).toHaveBeenCalledWith([file]);
  });

  it('publishes chosen files', () => {
    const { onPublishFiles } = setup();
    const file = new File(['x'], 'report.PDF');
    fireEvent.change(screen.getByLabelText('Files to publish'), {
      target: { files: [file] },
    });
    expect(onPublishFiles).toHaveBeenCalledWith([file]);
  });

  it('leaves dragged text to the browser', () => {
    const { box, onPublishFiles } = setup();
    // fireEvent returns false when the default action was prevented
    expect(drop(box, [], ['text/plain'])).toBe(true);
    expect(onPublishFiles).not.toHaveBeenCalled();
  });

  it('explains files it cannot publish', () => {
    const { box, onPublishFiles } = setup();
    drop(box, [new File(['x'], 'photo.png')]);
    expect(screen.getByRole('alert')).toHaveTextContent('At least one page');
    drop(
      box,
      Array.from({ length: 6 }, (_, i) => new File(['x'], `${i}.md`)),
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Maximum 5 files');
    expect(onPublishFiles).not.toHaveBeenCalled();
  });
});
