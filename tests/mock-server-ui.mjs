/**
 * Mock of @minecraft/server-ui 2.0.0 forms.
 */

export const FormCancelationReason = {
    UserBusy: 'UserBusy',
    UserClosed: 'UserClosed',
};

class BaseForm {
    constructor(kind) {
        this.kind = kind;
        this.titleText = '';
        this.bodyText = '';
        this.buttons = [];
    }
    title(text) {
        this.titleText = text;
        return this;
    }
    body(text) {
        this.bodyText = text;
        return this;
    }
    show(player) {
        player.formQueue.push(this);
        return new Promise((resolve) => {
            this._resolve = resolve;
        });
    }
    /** Test helper: select a button or cancel the form. */
    respond(selection, cancelationReason) {
        if (!this._resolve) {
            throw new Error('Form was not shown');
        }
        const resolve = this._resolve;
        this._resolve = null;
        resolve({ selection, canceled: selection === undefined, cancelationReason });
    }
}

export class ActionFormData extends BaseForm {
    constructor() {
        super('action');
    }
    button(text, icon) {
        this.buttons.push({ text, icon });
        return this;
    }
}

export class MessageFormData extends BaseForm {
    constructor() {
        super('message');
        this.buttonTexts = [];
    }
    button1(text) {
        this.buttonTexts[0] = text;
        return this;
    }
    button2(text) {
        this.buttonTexts[1] = text;
        return this;
    }
}
